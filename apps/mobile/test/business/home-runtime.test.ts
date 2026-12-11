import { test } from "node:test";
import { verifyHomeRuntime } from "./home-runtime-fixtures.js";

test("Lulu home fixtures preserve safe readback, configuration generations and no replay", verifyHomeRuntime);
