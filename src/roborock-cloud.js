import * as crypto from "node:crypto";
import { gunzipSync } from "node:zlib";
import axios from "axios";
import mqtt from "mqtt";
import { logDebug } from "./debug.js";

const REGION_CONFIG = {
    eu: { apiBaseUrl: "https://euiot.roborock.com", loginCountry: "DE", loginCountryCode: "49" },
    us: { apiBaseUrl: "https://usiot.roborock.com", loginCountry: "US", loginCountryCode: "1" },
    cn: { apiBaseUrl: "https://cniot.roborock.com", loginCountry: "CN", loginCountryCode: "86" },
    asia: { apiBaseUrl: "https://api.roborock.com", loginCountry: "SG", loginCountryCode: "65" },
};

const SALT = "TXdfu$jyZ#TZHsg4";

export class RoborockTwoStepRequiredError extends Error {
    constructor() {
        super("Roborock requested two-step verification. A code has been sent to your account email.");
        this.name = "RoborockTwoStepRequiredError";
    }
}

export function requiresRoborockTwoStep(result) {
    const message = String(result?.msg || result?.message || "").toLowerCase();
    return Number(result?.code) === 2031 || /need two[- ]step|two[- ]step.*valid|two[- ]factor|2fa/.test(message);
}

export function getRoborockDeviceOptions(devices) {
    const seen = new Set();
    return (Array.isArray(devices) ? devices : [])
        .filter(device => {
            const duid = typeof device?.duid === "string" ? device.duid.trim() : "";
            if (!duid || seen.has(duid)) {
                return false;
            }
            seen.add(duid);
            return true;
        })
        .map(device => {
            const duid = device.duid.trim();
            const name = typeof device.name === "string" ? device.name.trim() : "";
            return {
                value: duid,
                label: name ? `${name} (${duid})` : duid,
            };
        });
}

const STATUS_DPS_FIELDS = Object.freeze({
    120: "error_code",
    121: "state",
    122: "battery",
    123: "fan_power",
    124: "water_box_mode",
    133: "charge_status",
});

function getRpcReply(dps) {
    const raw = dps?.[102];
    if (raw !== undefined && raw !== null) {
        return typeof raw === "string" ? JSON.parse(raw) : raw;
    }
    if (dps && Object.hasOwn(dps, "id") && (Object.hasOwn(dps, "result") || Object.hasOwn(dps, "error"))) {
        return dps;
    }
    return null;
}

export function getStatusFromPayload(payload) {
    const dps = payload?.dps;
    if (!dps || typeof dps !== "object") {
        return null;
    }
    const status = {};
    const reply = getRpcReply(dps);
    if (reply) {
        const result = Array.isArray(reply?.result) ? reply.result[0] : reply?.result;
        if (result && typeof result === "object" && !Array.isArray(result) &&
            Object.values(STATUS_DPS_FIELDS).some(key => Object.hasOwn(result, key))) {
            Object.assign(status, result);
        }
    }
    for (const [id, key] of Object.entries(STATUS_DPS_FIELDS)) {
        const value = dps[id];
        if (typeof value === "number" && Number.isFinite(value)) {
            status[key] = value;
        }
    }
    return Object.keys(status).length ? status : null;
}

function md5hex(value) {
    return crypto.createHash("md5").update(value).digest("hex");
}

function md5bin(value) {
    return crypto.createHash("md5").update(value).digest();
}

function encodeTimestampForCrypto(timestamp) {
    const hex = timestamp.toString(16).padStart(8, "0").split("");
    return [5, 6, 3, 7, 1, 2, 0, 4].map(index => hex[index]).join("");
}

function encryptV1(payload, localKey, timestamp) {
    const key = md5bin(encodeTimestampForCrypto(timestamp) + localKey + SALT);
    const cipher = crypto.createCipheriv("aes-128-ecb", key, null);
    return Buffer.concat([cipher.update(Buffer.isBuffer(payload) ? payload : Buffer.from(payload)), cipher.final()]);
}

function decryptV1(payload, localKey, timestamp) {
    const key = md5bin(encodeTimestampForCrypto(timestamp) + localKey + SALT);
    const decipher = crypto.createDecipheriv("aes-128-ecb", key, null);
    return Buffer.concat([decipher.update(payload), decipher.final()]);
}

function appendCrc(buffer) {
    const crc = requireCrc32(buffer.subarray(0, buffer.length - 4));
    buffer.writeUInt32BE(crc, buffer.length - 4);
    return buffer;
}

function requireCrc32(buffer) {
    let crc = 0xffffffff;
    for (const byte of buffer) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) {
            crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

export class RoborockCloudClient {
    constructor(config, adapter = null) {
        this.config = config;
        this.adapter = adapter;
        this.userData = null;
        this.realApi = null;
        this.homeData = null;
        this.mqttClient = null;
        this.mqttUser = "";
        this.connected = false;
        this.messageId = 300;
        this.devices = [];
        this.statusQueue = Promise.resolve();
        this.pendingRequests = new Map();
        this.mapNonce = crypto.randomBytes(16);
        this.mqttMessagesReceived = 0;
        this.loginApi = null;
        this.pollTimer = null;
        this.stopRequested = false;
    }

    async login() {
        const username = String(this.config.username || "").trim();
        const password = String(this.config.password || "");
        const region = String(this.config.region || "eu").trim().toLowerCase();
        const regionConfig = REGION_CONFIG[region] || REGION_CONFIG.eu;
        if (!username) {
            throw new Error("Configure the Roborock account email.");
        }
        const loginApi = axios.create({
            baseURL: regionConfig.apiBaseUrl,
            timeout: 10_000,
            headers: {
                header_clientid: crypto.createHash("md5").update(username).update("applehome-roborock").digest("base64"),
                header_appversion: "4.57.02",
                header_clientlang: "de",
                header_phonemodel: "Pixel 9 Pro XL",
                header_phonesystem: "Android",
            },
        });
        this.loginApi = loginApi;
        if (await this.restoreSession(username, region)) {
            return this.devices;
        }
        if (!password) {
            throw new Error("Configure the Roborock account password.");
        }

        const verificationCode = String(this.config.verificationCode || "").trim();
        let loginResult;
        if (verificationCode) {
            loginResult = await this.loginWithEmailCode(loginApi, username, regionConfig, verificationCode);
        } else {
            const signature = await this.getLoginSignature(loginApi);
            const derivedKey = signature.k.slice(4) + signature.k.slice(0, 4);
            const cipher = crypto.createCipheriv("aes-128-ecb", Buffer.from(derivedKey, "utf8"), null);
            const encryptedPassword = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]).toString("base64");
            const params = new URLSearchParams({
                email: username,
                password: encryptedPassword,
                majorVersion: "14",
                minorVersion: "0",
            });
            loginResult = await this.postLogin(loginApi, "api/v4/auth/email/login/pwd", params.toString(), {
                headers: { "x-mercy-k": signature.k, "x-mercy-ks": signature.nonce },
            });
            if (requiresRoborockTwoStep(loginResult)) {
                await this.requestEmailCode(loginApi, username);
                throw new RoborockTwoStepRequiredError();
            }
        }

        if (loginResult?.code !== 200 || !loginResult?.data?.token || !loginResult?.data?.rriot) {
            throw new Error(`Roborock login failed: ${loginResult?.msg || "unknown error"}`);
        }

        this.userData = loginResult.data;
        this.loginApi.defaults.headers.common.Authorization = this.userData.token;
        await this.initializeRealApi(loginApi);
        await this.loadHomeData();
        this.devices = [...(this.homeData?.devices || []), ...(this.homeData?.receivedDevices || [])];
        return this.devices;
    }

    async restoreSession(username, region) {
        if (!this.adapter) {
            return false;
        }
        const state = await this.adapter.getStateAsync("cloudSession");
        if (!state?.val) {
            return false;
        }
        const saved = JSON.parse(this.adapter.decrypt(String(state.val)));
        if (saved.username !== username.toLowerCase() || saved.region !== region || !saved.userData?.token || !saved.userData?.rriot) {
            return false;
        }

        this.userData = saved.userData;
        this.loginApi.defaults.headers.common.Authorization = this.userData.token;
        await this.initializeRealApi();
        try {
            await this.loadHomeData();
        } catch (error) {
            if (!this.isInvalidSessionError(error)) {
                throw error;
            }
            this.userData = null;
            this.realApi = null;
            await this.adapter.setStateAsync("cloudSession", { val: "", ack: true });
            return false;
        }
        this.devices = [...(this.homeData?.devices || []), ...(this.homeData?.receivedDevices || [])];
        return true;
    }

    isInvalidSessionError(error) {
        const response = error?.response;
        const responseData = response?.data;
        const message = String(responseData?.msg || responseData?.message || "").toLowerCase();
        return response?.status === 401 || Number(responseData?.code) === 401 ||
            message.includes("invalid token") || message.includes("auth_failed") ||
            String(error?.message || "").toLowerCase().includes("invalid roborock cloud session");
    }

    async persistSession() {
        if (!this.adapter || !this.userData) {
            return;
        }
        const username = String(this.config.username).trim().toLowerCase();
        const region = String(this.config.region || "eu").trim().toLowerCase();
        const encrypted = this.adapter.encrypt(JSON.stringify({
            username,
            region,
            userData: this.userData,
        }));
        await this.adapter.setStateAsync("cloudSession", { val: encrypted, ack: true });
    }

    async getLoginSignature(loginApi) {
        const nonce = crypto.randomBytes(12).toString("base64").substring(0, 16).replace(/\+/g, "X").replace(/\//g, "Y");
        const response = await loginApi.post(`api/v3/key/sign?s=${nonce}`);
        const k = response.data?.data?.k;
        if (!k) {
            throw new Error("Roborock login signing failed.");
        }
        return { nonce, k };
    }

    async postLogin(loginApi, path, body, options) {
        try {
            const response = await loginApi.post(path, body, options);
            return response.data;
        } catch (error) {
            const responseData = error?.response?.data;
            if (responseData && typeof responseData === "object" && "code" in responseData) {
                return responseData;
            }
            throw error;
        }
    }

    async requestEmailCode(loginApi, username) {
        const params = new URLSearchParams({
            type: "login",
            email: username,
            platform: "",
        });
        const response = await loginApi.post("api/v4/email/code/send", params.toString());
        if (response.data?.code !== 200) {
            throw new Error(`Could not send Roborock verification code: ${response.data?.msg || "unknown error"}`);
        }
    }

    async loginWithEmailCode(loginApi, username, regionConfig, code) {
        const signature = await this.getLoginSignature(loginApi);
        const params = new URLSearchParams({
            country: regionConfig.loginCountry,
            countryCode: regionConfig.loginCountryCode,
            email: username,
            code,
            majorVersion: "14",
            minorVersion: "0",
        });
        return this.postLogin(loginApi, "api/v4/auth/email/login/code", params.toString(), {
            headers: { "x-mercy-k": signature.k, "x-mercy-ks": signature.nonce },
        });
    }

    async initializeRealApi() {
        const rriot = this.userData.rriot;
        this.realApi = axios.create({
            baseURL: rriot.r.a,
            timeout: 10_000,
            headers: {
                "x-iotsdk-version": "1.0.1",
                "x-app-name": "com.roborock.smart",
                "x-app-version-code": "100834",
                "x-app-version-name": "4.57.02",
                "x-uid": rriot.u,
                "User-Agent": "UA=RRSDKAndroid/1.0.1",
            },
        });
        this.realApi.interceptors.request.use(config => {
            const timestamp = Math.floor(Date.now() / 1000);
            const nonce = crypto.randomBytes(6).toString("base64").substring(0, 6).replace(/[+/]/g, value => value === "+" ? "X" : "Y");
            const url = new URL(config.url || "/", config.baseURL || "http://dummy");
            const urlPath = url.pathname + url.search;
            const prestr = [rriot.u, rriot.s, nonce, timestamp, md5hex(urlPath), "", ""].join(":");
            const mac = crypto.createHmac("sha256", rriot.h).update(prestr).digest("base64");
            config.headers.Authorization = `Hawk id="${rriot.u}", s="${rriot.s}", ts="${timestamp}", nonce="${nonce}", mac="${mac}"`;
            return config;
        });
    }

    async loadHomeData() {
        const homeResponse = await this.loginApi.get("api/v1/getHomeDetail");
        if (Number(homeResponse.data?.code) === 401 ||
            /invalid token|auth_failed/i.test(String(homeResponse.data?.msg || ""))) {
            throw new Error("Invalid Roborock cloud session.");
        }
        const rrHomeId = homeResponse.data?.data?.rrHomeId;
        if (!rrHomeId) {
            throw new Error("Could not determine the Roborock home.");
        }
        const response = await this.realApi.get(`v3/user/homes/${rrHomeId}`);
        if (Number(response.data?.code) === 401 ||
            /invalid token|auth_failed/i.test(String(response.data?.msg || ""))) {
            throw new Error("Invalid Roborock cloud session.");
        }
        if (!response.data?.success || !response.data?.result) {
            throw new Error("Could not load Roborock home devices.");
        }
        this.homeData = response.data.result;
    }

    async connectMqtt(onStatus) {
        const rriot = this.userData.rriot;
        this.mqttUser = md5hex(`${rriot.u}:${rriot.k}`).substring(2, 10);
        const mqttPassword = md5hex(`${rriot.s}:${rriot.k}`).substring(16);
        const client = this.createMqttClient(rriot.r.m, {
            clientId: this.mqttUser,
            username: this.mqttUser,
            password: mqttPassword,
            keepalive: 30,
            reconnectPeriod: 5000,
            clean: true,
            resubscribe: false,
        });
        this.mqttClient = client;

        await new Promise((resolve, reject) => {
            let settled = false;
            let generation = 0;
            let subscriptionTimer;
            const failStartup = error => {
                if (settled) return;
                settled = true;
                generation++;
                clearTimeout(timeout);
                clearTimeout(subscriptionTimer);
                client.end(true);
                reject(error);
            };
            const timeout = setTimeout(() => failStartup(new Error("Roborock MQTT connection timed out.")), 10000);
            client.on("connect", () => {
                const current = ++generation;
                clearTimeout(subscriptionTimer);
                this.connected = false;
                const topic = `rr/m/o/${rriot.u}/${this.mqttUser}/#`;
                const subscriptionFailed = failure => {
                    if (!settled) failStartup(failure);
                    else {
                        generation++;
                        this.adapter?.log.warn(`Roborock MQTT subscription failed: ${failure.message}`);
                        client.stream.destroy();
                    }
                };
                subscriptionTimer = setTimeout(() => {
                    if (current === generation && !this.stopRequested) {
                        subscriptionFailed(new Error("Roborock MQTT subscription timed out."));
                    }
                }, 10000);
                client.subscribe(topic, (error, granted) => {
                    if (current !== generation || this.stopRequested) return;
                    clearTimeout(subscriptionTimer);
                    if (error || !granted?.length || granted.some(entry => entry.qos > 2)) {
                        subscriptionFailed(error || new Error("Roborock MQTT subscription was rejected."));
                    } else if (!settled) {
                        this.connected = true;
                        settled = true;
                        clearTimeout(timeout);
                        resolve();
                    } else {
                        this.connected = true;
                    }
                });
            });
            client.on("error", error => {
                if (!settled) failStartup(error);
                else this.adapter?.log.warn(`Roborock MQTT error: ${error.message}`);
            });
            client.on("close", () => {
                generation++;
                clearTimeout(subscriptionTimer);
                this.connected = false;
                this.rejectPendingRequests("Roborock MQTT connection closed.");
            });
            client.on("reconnect", () => { this.connected = false; });
            client.on("message", (topic, message) => this.handleMqttMessage(message, onStatus, topic));
        });
    }

    createMqttClient(url, options) {
        return mqtt.connect(url, options);
    }

    reconnectMqtt() {
        if (!this.connected || !this.mqttClient || this.stopRequested) return;
        this.connected = false;
        this.mqttClient.stream.destroy();
    }

    handleMqttMessage(message, onStatus, topic = "") {
        this.mqttMessagesReceived++;
        const topicDevice = topic.split("/").filter(Boolean).reverse()
            .find(part => this.devices.some(device => device.duid === part));
        let offset = 0;
        while (offset + 23 <= message.length) {
            const version = message.toString("latin1", offset, offset + 3);
            if (version !== "1.0") {
                offset += 23;
                continue;
            }
            const seq = message.readUInt32BE(offset + 3);
            const timestamp = message.readUInt32BE(offset + 11);
            const protocol = message.readUInt16BE(offset + 15);
            const payloadLength = message.readUInt16BE(offset + 17);
            const frameLength = 23 + payloadLength;
            if (offset + frameLength > message.length) {
                break;
            }
            const frame = message.subarray(offset, offset + frameLength);
            const expectedCrc = frame.readUInt32BE(frame.length - 4);
            if (requireCrc32(frame.subarray(0, frame.length - 4)) !== expectedCrc) {
                offset += frameLength;
                continue;
            }
            const encrypted = frame.subarray(19, frame.length - 4);
            for (const device of this.devices) {
                if (!device.localKey) {
                    continue;
                }
                if (protocol === 301 && topicDevice !== device.duid) {
                    continue;
                }
                let decoded;
                try {
                    decoded = decryptV1(encrypted, device.localKey, timestamp);
                } catch {
                    // Try the next device local key.
                    continue;
                }
                if (protocol === 301) {
                    this.handleMapReply(device.duid, decoded);
                    break;
                }
                let payload;
                try {
                    payload = JSON.parse(decoded.toString("utf8"));
                } catch {
                    continue;
                }
                let status;
                try {
                    for (const pending of this.pendingRequests.values()) {
                        if (pending.duid === device.duid) pending.decodedMessages++;
                    }
                    this.handleReply(device.duid, payload);
                    status = getStatusFromPayload(payload);
                } catch {
                    this.logStatusError(new Error("Invalid Roborock status reply."));
                    break;
                }
                if (status) {
                    this.statusQueue = this.statusQueue
                        .then(() => onStatus(device.duid, status))
                        .catch(error => this.logStatusError(error));
                }
                break;
            }
            offset += frameLength;
        }
    }

    logStatusError(error) {
        const message = `Could not update Roborock status: ${error}`;
        if (this.adapter) {
            this.adapter.log.warn(message);
        } else {
            console.warn(message);
        }
    }

    logDebug(label, details) {
        logDebug(this.adapter, this.config, label, details);
    }

    handleReply(duid, payload) {
        const reply = getRpcReply(payload?.dps);
        const rawId = reply?.id;
        const id = typeof rawId === "string" && /^(0|[1-9]\d*)$/.test(rawId) ? Number(rawId) : rawId;
        const pending = this.pendingRequests.get(id);
        if (!pending || pending.duid !== duid) {
            return;
        }
        if (pending.map && !reply.error &&
            (reply.result === "ok" || Array.isArray(reply.result) && reply.result.length === 1 && reply.result[0] === "ok")) {
            return;
        }
        this.pendingRequests.delete(id);
        clearTimeout(pending.timer);
        if (reply.error) {
            this.logDebug("Roborock command reply", { method: pending.method, error: reply.error });
            const code = reply.error.code;
            const suffix = Number.isSafeInteger(code) ? ` (code ${code})` : "";
            pending.reject(new Error(`Roborock ${pending.method} returned an error${suffix}.`));
        } else if (!Object.hasOwn(reply, "result")) {
            this.logDebug("Roborock command reply", { method: pending.method, error: "Missing result" });
            pending.reject(new Error(`Roborock ${pending.method} returned no result.`));
        } else {
            this.logDebug("Roborock command reply", { method: pending.method, result: reply.result });
            pending.resolve(reply.result);
        }
    }

    handleMapReply(duid, payload) {
        if (payload.length < 24 || !this.userData?.rriot?.k) return;
        const endpoint = md5bin(this.userData.rriot.k).subarray(8, 14).toString("base64");
        const target = payload.subarray(0, 15).toString("utf8").replace(/\0+$/, "");
        if (!target.startsWith(endpoint)) return;
        const id = payload.readUInt16LE(16);
        const pending = this.pendingRequests.get(id);
        if (!pending || !pending.map || pending.duid !== duid) return;
        this.pendingRequests.delete(id);
        clearTimeout(pending.timer);
        try {
            const decipher = crypto.createDecipheriv("aes-128-cbc", this.mapNonce, Buffer.alloc(16));
            const compressed = Buffer.concat([decipher.update(payload.subarray(24)), decipher.final()]);
            pending.resolve(gunzipSync(compressed, { maxOutputLength: 8 * 1024 * 1024 }));
        } catch (error) {
            pending.reject(new Error(`Could not decode Roborock map response: ${error.message}`));
        }
    }

    buildRequest(device, method, params, map = false) {
        const timestamp = Math.floor(Date.now() / 1000);
        let messageId;
        for (let attempt = 0; attempt < 65535; attempt++) {
            this.messageId = this.messageId % 65535 + 1;
            if (!this.pendingRequests.has(this.messageId)) {
                messageId = this.messageId;
                break;
            }
        }
        if (messageId === undefined) throw new Error("No Roborock request IDs are available.");
        const security = map ? {
            endpoint: md5bin(this.userData.rriot.k).subarray(8, 14).toString("base64"),
            nonce: this.mapNonce.toString("hex"),
        } : undefined;
        const inner = JSON.stringify({ id: messageId, method, params, ...(security ? { security } : {}) });
        const payload = JSON.stringify({ dps: { 101: inner }, t: timestamp });
        const encrypted = encryptV1(payload, device.localKey, timestamp);
        const random = crypto.randomInt(1000, 999999);
        const seq = this.messageId;
        const buffer = Buffer.alloc(19 + encrypted.length + 4);
        buffer.write("1.0", 0, "latin1");
        buffer.writeUInt32BE(seq, 3);
        buffer.writeUInt32BE(random, 7);
        buffer.writeUInt32BE(timestamp, 11);
        buffer.writeUInt16BE(101, 15);
        buffer.writeUInt16BE(encrypted.length, 17);
        encrypted.copy(buffer, 19);
        return appendCrc(buffer);
    }

    async sendRequest(device, method, params) {
        if (!this.connected || !this.mqttClient) {
            throw new Error("Roborock MQTT connection is unavailable.");
        }
        const rriot = this.userData.rriot;
        const topic = `rr/m/i/${rriot.u}/${this.mqttUser}/${device.duid}`;
        this.logDebug("Roborock command sent", { duid: device.duid, method, params, expectsReply: false });
        try {
            await new Promise((resolve, reject) => {
                this.mqttClient.publish(topic, this.buildRequest(device, method, params), { qos: 1 }, error => error ? reject(error) : resolve());
            });
        } catch (error) {
            this.logDebug("Roborock command publish failed", { method, error: String(error) });
            throw error;
        }
    }

    async request(device, method, params, timeoutMs = 10000, { map = false } = {}) {
        if (!this.connected || !this.mqttClient) {
            throw new Error("Roborock MQTT connection is unavailable.");
        }
        const packet = this.buildRequest(device, method, params, map);
        const id = this.messageId;
        const topic = `rr/m/i/${this.userData.rriot.u}/${this.mqttUser}/${device.duid}`;
        this.logDebug("Roborock command sent", { duid: device.duid, method, params, expectsReply: true });
        return new Promise((resolve, reject) => {
            const initialMessages = this.mqttMessagesReceived;
            const timer = setTimeout(() => {
                const pending = this.pendingRequests.get(id);
                this.pendingRequests.delete(id);
                const error = new Error(`Roborock ${method} timed out. Received ${this.mqttMessagesReceived - initialMessages} MQTT message(s), ${pending?.decodedMessages ?? 0} decoded for this device while waiting.`);
                this.logDebug("Roborock command timed out", { method, error: error.message });
                reject(error);
            }, timeoutMs);
            this.pendingRequests.set(id, { duid: device.duid, method, timer, resolve, reject, decodedMessages: 0, map });
            const onPublish = error => {
                if (error && this.pendingRequests.has(id)) {
                    clearTimeout(timer);
                    this.pendingRequests.delete(id);
                    this.logDebug("Roborock command publish failed", { method, error: String(error) });
                    reject(error);
                }
            };
            try {
                this.mqttClient.publish(topic, packet, { qos: 1 }, onPublish);
            } catch (error) {
                onPublish(error);
            }
        });
    }

    rejectPendingRequests(message) {
        for (const pending of this.pendingRequests.values()) {
            clearTimeout(pending.timer);
            pending.reject(new Error(message));
        }
        this.pendingRequests.clear();
    }

    async stop() {
        this.stopRequested = true;
        this.connected = false;
        this.rejectPendingRequests("Roborock client stopped.");
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
        await new Promise(resolve => {
            if (!this.mqttClient) {
                resolve();
                return;
            }
            this.mqttClient.end(false, resolve);
        });
    }
}
