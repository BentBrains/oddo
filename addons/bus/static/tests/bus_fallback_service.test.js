import {
    addBusServiceListeners,
    defineBusModels,
    startBusService,
} from "@bus/../tests/bus_test_helpers";
import { WEBSOCKET_CLOSE_CODES, WORKER_STATE } from "@bus/workers/websocket_worker";
import { describe, expect, test } from "@odoo/hoot";
import { runAllTimers, advanceTime } from "@odoo/hoot-dom";
import { getService, makeMockEnv, MockServer } from "@web/../tests/web_test_helpers";
import { getWebSocketWorker } from "./mock_websocket";

defineBusModels();
describe.current.tags("desktop");

const fallbackMethod = () => {
    expect.step("fallbackMethod called");
};

test("bus fallback is started when disconnected", async () => {
    addBusServiceListeners(
        ["BUS:CONNECT", () => expect.step("BUS:CONNECT")],
        ["BUS:DISCONNECT", () => expect.step("BUS:DISCONNECT")]
    );

    await makeMockEnv();
    const worker = getWebSocketWorker();
    const busFallbackService = getService("bus_fallback_service");
    busFallbackService.registerFallback(fallbackMethod, 1000);

    startBusService();
    await runAllTimers();
    await expect.waitForSteps(["BUS:CONNECT"]);
    expect(worker.state).toBe(WORKER_STATE.CONNECTED);
    expect(busFallbackService.state).toBe(false);

    MockServer.env["bus.bus"]._simulateDisconnection(WEBSOCKET_CLOSE_CODES.KEEP_ALIVE_TIMEOUT);
    await expect.waitForSteps(["fallbackMethod called"]);
    expect(busFallbackService.state).toBe(true);
    await expect.waitForSteps(["BUS:DISCONNECT"]);
    expect(worker.state).toBe(WORKER_STATE.DISCONNECTED);

    expect.step("BUS:CONNECT");
    await expect.waitForSteps(["BUS:CONNECT"]);
    expect(busFallbackService.state).toBe(false);
    expect(worker.state).toBe(WORKER_STATE.CONNECTED);
});

test("bus fallback interval is respected", async () => {
    await makeMockEnv();
    const busFallbackService = getService("bus_fallback_service");
    const worker = getWebSocketWorker();
    expect(worker.state).toBe(WORKER_STATE.IDLE);
    busFallbackService.registerFallback(fallbackMethod, 100);

    busFallbackService.startFallbacks();
    await advanceTime(200);
    await runAllTimers();
    await expect.waitForSteps(["fallbackMethod called", "fallbackMethod called"]);
    busFallbackService.stopFallbacks();

    await runAllTimers();
    expect.step("No more fallbackMethod called");
    await expect.waitForSteps(["No more fallbackMethod called"]);
});
