import * as crypto from "node:crypto";
import * as utils from "@iobroker/adapter-core";
import { RoborockMatterBridge } from "./src/bridge.js";
import {
    getRoborockDeviceOptions,
    RoborockCloudClient,
    RoborockTwoStepRequiredError,
} from "./src/roborock-cloud.js";

class AppleHomeRoborock extends utils.Adapter {
    constructor(options = {}) {
        super({
            ...options,
            name: "applehome-roborock",
        });
        this.roborockDeviceOptionsCache = new Map();
        this.bridge = new RoborockMatterBridge(this);
        this.on("ready", () => void this.bridge.start());
        this.on("stateChange", (id, state) => void this.bridge.onForeignStateChange(id, state));
        this.on("message", obj => void this.onMessage(obj));
        this.on("unload", callback => void this.bridge.stop(callback));
    }

    async onMessage(obj) {
        if (!obj?.callback) {
            return;
        }

        if (obj.command === "getMatterPairingCode") {
            this.sendTo(obj.from, obj.command, this.bridge.getMatterPairingCode(), obj.callback);
            return;
        }
        if (obj.command === "getMatterManualPairingCode") {
            this.sendTo(obj.from, obj.command, this.bridge.getMatterManualPairingCode(), obj.callback);
            return;
        }
        if (obj.command === "getMatterConnectionStatus") {
            this.sendTo(obj.from, obj.command, this.bridge.getMatterConnectionStatus(), obj.callback);
            return;
        }
        if (obj.command === "getLiveMapStatus") {
            this.sendTo(obj.from, obj.command, this.bridge.getLiveMapStatus(), obj.callback);
            return;
        }
        if (obj.command === "getLiveMapImage") {
            try {
                this.sendTo(obj.from, obj.command, await this.bridge.getLiveMapImage(), obj.callback);
            } catch (error) {
                this.log.warn(`Could not load the Roborock map in settings: ${error.message}`);
                const message = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="80"><text x="10" y="40">Map unavailable. Check the ioBroker log.</text></svg>';
                this.sendTo(obj.from, obj.command, `data:image/svg+xml;base64,${Buffer.from(message).toString("base64")}`, obj.callback);
            }
            return;
        }
        if (obj.command === "getWidgetData") {
            this.sendTo(obj.from, obj.command, this.bridge.getWidgetData(), obj.callback);
            return;
        }
        if (obj.command === "getWidgetMap") {
            try {
                this.sendTo(obj.from, obj.command, await this.bridge.getWidgetMap(obj.message?.mapId), obj.callback);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.sendTo(obj.from, obj.command, { error: message }, obj.callback);
            }
            return;
        }
        if (obj.command === "runWidgetCommand") {
            try {
                await this.bridge.handleWidgetCommand(obj.message || {});
                this.sendTo(obj.from, obj.command, { ok: true }, obj.callback);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.sendTo(obj.from, obj.command, { error: message }, obj.callback);
            }
            return;
        }
        if (!["getRoborockDevices", "testRoborockLogin"].includes(obj.command)) {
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

        const cacheKey = JSON.stringify([
            String(config.username).trim().toLowerCase(),
            String(config.region || "eu"),
            crypto.createHash("sha256").update(String(config.password)).digest("hex"),
        ]);
        if (obj.command === "getRoborockDevices" && this.roborockDeviceOptionsCache.has(cacheKey)) {
            this.sendTo(obj.from, obj.command, this.roborockDeviceOptionsCache.get(cacheKey), obj.callback);
            return;
        }

        try {
            const client = new RoborockCloudClient(config, this);
            const devices = await client.login();
            await client.persistSession();
            const options = getRoborockDeviceOptions(devices);
            this.roborockDeviceOptionsCache.clear();
            this.roborockDeviceOptionsCache.set(cacheKey, options);
            if (obj.command === "getRoborockDevices") {
                this.sendTo(obj.from, obj.command, options, obj.callback);
                return;
            }

            this.sendTo(obj.from, obj.command, {
                result: `Login successful. Found ${devices.length} device(s).`,
            }, obj.callback);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (error instanceof RoborockTwoStepRequiredError) {
                this.sendTo(obj.from, obj.command, { result: message }, obj.callback);
                return;
            }
            this.log.warn(`Roborock settings login failed: ${message}`);
            this.sendTo(obj.from, obj.command, { error: message }, obj.callback);
        }
    }
}

new AppleHomeRoborock();
