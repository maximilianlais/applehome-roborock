import * as utils from "@iobroker/adapter-core";
import { RoborockMatterBridge } from "./src/bridge.js";
import { getRoborockDeviceOptions, RoborockCloudClient } from "./src/roborock-cloud.js";

class AppleHomeRoborock extends utils.Adapter {
    constructor(options = {}) {
        super({
            ...options,
            name: "applehome-roborock",
        });

        this.bridge = new RoborockMatterBridge(this);
        this.on("ready", () => void this.bridge.start());
        this.on("stateChange", (id, state) => void this.bridge.onForeignStateChange(id, state));
        this.on("message", obj => void this.onMessage(obj));
        this.on("unload", callback => void this.bridge.stop(callback));
    }

    async onMessage(obj) {
        if (!obj?.callback || !["getRoborockDevices", "testRoborockLogin"].includes(obj.command)) {
            return;
        }

        const config = obj.message || {};
        if (!String(config.username || "").trim() || !String(config.password || "")) {
            const response = obj.command === "getRoborockDevices"
                ? []
                : { error: "Enter your Roborock email and password first." };
            this.sendTo(obj.from, obj.command, response, obj.callback);
            return;
        }

        try {
            const client = new RoborockCloudClient(config);
            const devices = await client.login();
            if (obj.command === "getRoborockDevices") {
                this.sendTo(obj.from, obj.command, getRoborockDeviceOptions(devices), obj.callback);
                return;
            }

            this.sendTo(obj.from, obj.command, {
                result: `Login successful. Found ${devices.length} device(s).`,
            }, obj.callback);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.log.warn(`Roborock settings login failed: ${message}`);
            this.sendTo(obj.from, obj.command, { error: message }, obj.callback);
        }
    }
}

new AppleHomeRoborock();
