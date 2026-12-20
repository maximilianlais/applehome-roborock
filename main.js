import * as utils from "@iobroker/adapter-core";
import { RoborockMatterBridge } from "./src/bridge.js";

class AppleHomeRoborock extends utils.Adapter {
    constructor(options = {}) {
        super({
            ...options,
            name: "applehome-roborock",
        });

        this.bridge = new RoborockMatterBridge(this);
        this.on("ready", () => void this.bridge.start());
        this.on("stateChange", (id, state) => void this.bridge.onForeignStateChange(id, state));
        this.on("unload", callback => void this.bridge.stop(callback));
    }
}

new AppleHomeRoborock();
