import { rpc } from "@web/core/network/rpc";

/**
 * Collect the records targeted by the delayed-translation elements under
 * `root`, deduplicated by record. Elements flagged `.o_dirty` are skipped.
 *
 * @param {ParentNode} root - element/document to search.
 * @returns {Map<string, {key: string, model: string, id: number, field: string}>}
 *
 */
export function collectDelayedTranslationRecords(root) {
    const records = new Map();
    for (const el of root.querySelectorAll(".o_delay_translation:not(.o_dirty)")) {
        const { oeModel, oeId, oeField } = el.dataset;
        if (!oeModel || !oeId || !oeField) {
            continue;
        }
        const key = `${oeModel}::${oeId}::${oeField}`;
        if (!records.has(key)) {
            records.set(key, { key, model: oeModel, id: Number(oeId), field: oeField });
        }
    }
    return records;
}

/**
 * Build the RPC calls that flush the delayed translations found under `root`.
 * Each record is flushed with an empty payload, which makes the server
 * materialize its currently delayed value into the confirmed translation.
 *
 * @param {ParentNode} root - element/document to search.
 * @param {string} lang - current website language code.
 * @param {object} [options]
 * @param {Iterable<string>} [options.skipKeys] - `model::id::field` keys to
 *        leave untouched, e.g. records already saved with a new value.
 * @returns {Promise[]} the update RPC promises.
 */
export function flushDelayedTranslations(root, lang, { skipKeys = [] } = {}) {
    const skip = new Set(skipKeys);
    const translations = { [lang]: {} };
    const proms = [];
    for (const record of collectDelayedTranslationRecords(root).values()) {
        if (skip.has(record.key)) {
            continue;
        }
        proms.push(
            rpc("/website/field/translation/update", {
                model: record.model,
                record_id: [record.id],
                field_name: record.field,
                translations,
            })
        );
    }
    return proms;
}
