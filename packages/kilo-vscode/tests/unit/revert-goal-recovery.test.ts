import { it } from "bun:test"
import { fixture } from "../fixtures/run"

it("offers Goal recovery from the Revert banner", () => fixture("revert-goal-recovery"))
