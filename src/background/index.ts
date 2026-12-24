import { Coordinator } from "./coordinator.ts";

const coordinator = new Coordinator();
coordinator.registerListeners();
void coordinator.ensureInit().catch(() => undefined);
