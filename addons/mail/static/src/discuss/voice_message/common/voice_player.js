import { useRef } from "@web/owl2/utils";
import {
    Component,
    onMounted,
    onWillUnmount,
    props,
    proxy,
    signal,
    status,
    types,
} from "@odoo/owl";
import { browser } from "@web/core/browser/browser";
import { _t } from "@web/core/l10n/translation";
import { useService } from "@web/core/utils/hooks";
import { url } from "@web/core/utils/urls";
import { useOnChange } from "@mail/utils/common/hooks";

const WAVE_COLOR = "#7775";
const BAR_WIDTH = 3;
const BAR_GAP = 2;
const BAR_MIN_HEIGHT = 3;
const BAR_RADIUS = 1.5;
const WAVE_AMPLITUDE = 0.65;

export class VoicePlayer extends Component {
    static template = "mail.VoicePlayer";

    /** @type {number} */
    playRequestId = 0;
    /** @type {number} */
    lastPos = 0;
    /** @type {string} */
    progressColor;
    /** @type {number} */
    duration = 0;
    /** @type {boolean} */
    isAudioLoading = false;
    /** @type {string} */
    audioUrl;
    /** @type {number[]} */
    peaks;
    /** @type {number} */
    width;
    /** @type {number} */
    height;
    /** @type {HTMLElement} */
    wrapper;
    /** @type {HTMLElement} */
    progressWave;
    /** @type {HTMLAudioElement} */
    audioEl;
    /** @type {CanvasRenderingContext2D} */
    waveCtx;
    /** @type {CanvasRenderingContext2D} */
    progressCtx;

    setup() {
        super.setup();
        this.store = useService("mail.store");
        this.props = props({
            attachment: types.instanceOf(this.store["ir.attachment"].Class),
        });
        this.wrapperRef = useRef("wrapper");
        this.drawerRef = useRef("drawer");
        this.waveRef = useRef("wave");
        this.progressRef = useRef("progress");
        this.audioRef = signal(null);
        /** @type {import("@mail/discuss/voice_message/common/voice_message_service").VoiceMessageService} */
        this.voiceMessageService = useService("discuss.voice_message");
        this.notification = useService("notification");
        this.state = proxy({
            paused: true,
            playing: false,
            repeat: false,
            showControls: false,
            currentTime: "00 : 00",
            totalTime: "00 : 00",
        });
        useOnChange(
            () => [this.props.attachment.uploading],
            () => {
                if (!this.props.attachment.uploading) {
                    this.loadAudio();
                }
            },
            { initialRun: false }
        );
        onMounted(() => {
            this.initElements();
            this.audioEl = this.audioRef();
            this.audioEl.addEventListener("ended", () => this.pause({ end: true }));
            this.wrapper.addEventListener("click", (e) => {
                e.stopPropagation();
                if (this.props.attachment.uploading || this.isAudioLoading) {
                    return;
                }
                const clientX = (e.targetTouches ? e.targetTouches[0] : e).clientX;
                const bcr = this.wrapper.getBoundingClientRect();
                const progressPixels = clientX - bcr.left;
                const progress = Math.min(
                    Math.max(0, progressPixels / this.wrapper.scrollWidth),
                    1
                );
                this.seekTo(progress);
            });
            if (!this.props.attachment.uploading) {
                this.loadAudio();
            }
        });
        onWillUnmount(() => {
            if (this.state.playing) {
                this.pause();
            }
            this.destroyAudio();
        });
    }

    loadAudio() {
        if (this.isAudioLoading) {
            return;
        }
        this.isAudioLoading = true;
        return this._loadAudio()
            .catch((err) => {
                this.notification.add(err?.message, { type: "warning" });
            })
            .finally(() => {
                this.isAudioLoading = false;
            });
    }

    async _loadAudio() {
        this.destroyAudio();
        const blob = await this.fetchFile();
        const audioUrl = URL.createObjectURL(blob);
        this.audioUrl = audioUrl;
        if (this.audioEl) {
            this.audioEl.src = audioUrl;
        }
        const audioCtx = new browser.AudioContext();
        try {
            const arrayBuffer = await blob.arrayBuffer();
            const buffer = await audioCtx.decodeAudioData(arrayBuffer);
            this.duration = buffer.duration;
            this.state.totalTime = this.generateTime(Math.ceil(buffer.duration));
            this.setVisualTime(0);
            this.peaks = this.getPeaks(buffer);
            this.onProgress(0);
            this.drawWave(this.peaks);
            this.applySettings();
        } finally {
            try {
                await audioCtx.close();
            } catch (err) {
                if (err.name !== "InvalidStateError") {
                    this.notification.add(err?.message, { type: "warning" });
                }
            }
        }
    }

    async fetchFile() {
        const audioUrl = url(this.props.attachment.urlRoute, {
            ...this.props.attachment.urlQueryParams,
        });
        const response = await fetch(audioUrl);
        if (!response.ok) {
            throw new Error("HTTP error status: " + response.status);
        }
        return response.blob();
    }

    get voice() {
        return this.props.attachment.voice_ids?.[0];
    }

    get playIconClass() {
        if (this.state.playing) {
            return "fa-pause";
        }
        return this.state.repeat ? "fa-refresh" : "fa-play";
    }

    get playTitle() {
        if (this.state.playing) {
            return _t("Pause");
        }
        return this.state.repeat ? _t("Replay") : _t("Play");
    }

    applySettings() {
        if (this.audioEl) {
            this.audioEl.playbackRate = this.voice?.playbackRate ?? 1;
            this.audioEl.volume = this.voice?.volume ?? 1;
        }
    }

    play() {
        this.voiceMessageService.activePlayer?.pause();
        this.voiceMessageService.activePlayer = this;
        this.state.showControls = true;
        if (this.state.repeat) {
            this.seekTo(0);
        }
        this.state.repeat = false;
        this.applySettings();
        const requestId = ++this.playRequestId;
        this.audioEl
            .play()
            .then(() => {
                if (this.playRequestId !== requestId) {
                    return;
                }
                this.state.playing = true;
                this.state.paused = false;
                this.trackPlaybackProgress();
            })
            .catch(() => {
                if (this.playRequestId !== requestId) {
                    return;
                }
                this.voiceMessageService.activePlayer = null;
                this.state.paused = true;
                this.state.playing = false;
            });
    }

    pause(options) {
        this.playRequestId++;
        this.voiceMessageService.activePlayer = null;
        if (options?.end) {
            this.state.repeat = true;
            this.setVisualTime(Math.ceil(this.duration));
            this.onProgress(1);
        }
        this.audioEl?.pause();
        if (!options?.continue) {
            this.state.paused = true;
            this.state.playing = false;
        }
    }

    getPeaks(buffer) {
        const peaks = [];
        const sampleSize = buffer.length / this.barCount;
        const sampleStep = Math.max(1, Math.floor(sampleSize / 10));
        const chan = buffer.getChannelData(0);
        let i;
        for (i = 0; i < this.barCount; i++) {
            const start = Math.floor(i * sampleSize);
            const end = Math.floor(start + sampleSize);
            let max = 0;
            let j;
            for (j = start; j < end; j += sampleStep) {
                const value = Math.abs(chan[j]);
                if (value > max) {
                    max = value;
                }
            }
            peaks[i] = max;
        }
        return peaks;
    }

    onProgress(progress) {
        const position = Math.round(progress * this.width);
        if (position < this.lastPos || position - this.lastPos >= 1) {
            this.lastPos = position;
            this.progressWave.style.width = position + "px";
        }
    }

    seekTo(progress) {
        this.state.repeat = false;
        const elapsedTime = progress * this.duration;
        this.audioEl.currentTime = elapsedTime;
        this.setVisualTime(Math.floor(elapsedTime));
        this.onProgress(progress);
    }

    destroyAudio() {
        this.playRequestId++;
        this.audioEl?.pause();
        if (this.audioEl) {
            this.audioEl.removeAttribute("src");
            this.audioEl.load();
        }
        this.state.paused = true;
        this.state.playing = false;
        if (this.audioUrl) {
            URL.revokeObjectURL(this.audioUrl);
            this.audioUrl = "";
        }
        this.duration = 0;
        this.peaks = null;
        this.lastPos = 0;
        if (this.progressWave) {
            this.progressWave.style.width = "0px";
        }
        if (this.waveCtx && this.progressCtx && this.width && this.height) {
            this.waveCtx.clearRect(0, 0, this.width, this.height);
            this.progressCtx.clearRect(0, 0, this.width, this.height);
        }
    }

    trackPlaybackProgress() {
        if (status(this) === "destroyed") {
            return;
        }
        const time = this.audioEl?.currentTime ?? 0;
        if (this.state.playing) {
            this.setVisualTime(Math.floor(time));
            this.onProgress(Math.min(time / this.duration, 1));
            requestAnimationFrame(() => this.trackPlaybackProgress());
        }
    }

    generateTime(timeInSecond) {
        const second = timeInSecond % 60;
        const minute = Math.floor(timeInSecond / 60);
        return (
            (minute < 10 ? "0" + minute : minute) + " : " + (second < 10 ? "0" + second : second)
        );
    }

    setVisualTime(currentInSecond) {
        this.state.currentTime = this.generateTime(currentInSecond);
    }

    initElements() {
        this.wrapper = this.wrapperRef.el;
        this.progressWave = this.drawerRef.el;
        this.progressColor = getComputedStyle(this.wrapper).getPropertyValue("--primary");
        this.width = this.wrapper.clientWidth;
        this.height = this.wrapper.clientHeight;
        this.barCount = Math.max(1, Math.round((this.width + BAR_GAP) / (BAR_WIDTH + BAR_GAP)));
        const ratio = window.devicePixelRatio || 1;

        const wave = this.waveRef.el;
        wave.width = this.width * ratio;
        wave.height = this.height * ratio;
        wave.style.width = `${this.width}px`;
        wave.style.height = `${this.height}px`;
        this.waveCtx = wave.getContext("2d");
        this.waveCtx.scale(ratio, ratio);
        this.waveCtx.fillStyle = WAVE_COLOR;

        const progress = this.progressRef.el;
        progress.width = this.width * ratio;
        progress.height = this.height * ratio;
        progress.style.width = `${this.width}px`;
        progress.style.height = `${this.height}px`;
        this.progressCtx = progress.getContext("2d");
        this.progressCtx.scale(ratio, ratio);
        this.progressCtx.fillStyle = this.progressColor;
    }

    drawWave(peaks) {
        return requestAnimationFrame(() => {
            this.drawLines(peaks);
        });
    }

    drawLines(peaks) {
        this.drawLineToContext(this.waveCtx, peaks);
        this.drawLineToContext(this.progressCtx, peaks);
    }

    drawLineToContext(ctx, peaks) {
        const maxPeak = Math.max(...peaks) || 1;
        const pitch = (this.width + BAR_GAP) / peaks.length;
        ctx.beginPath();
        for (let i = 0; i < peaks.length; i++) {
            const h = Math.max(BAR_MIN_HEIGHT, (peaks[i] * this.height * WAVE_AMPLITUDE) / maxPeak);
            ctx.roundRect(Math.round(i * pitch), (this.height - h) / 2, BAR_WIDTH, h, BAR_RADIUS);
        }
        ctx.fill();
    }

    onClickPlayPause() {
        if (this.props.attachment.uploading || this.isAudioLoading) {
            return;
        }
        if (this.state.paused) {
            this.play();
        } else {
            this.pause();
        }
    }
}
