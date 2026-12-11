import { test } from "node:test";
import { verifyWakeRuntime } from "./voice-wake-fixtures.js";

test("wake runtime rotates standby detection and permission handling", verifyWakeRuntime);
