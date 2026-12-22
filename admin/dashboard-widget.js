class RoborockDashboardWidget extends HTMLElement {
    constructor() {
        super();
        const root = this.attachShadow({ mode: "open" });
        root.innerHTML = `
            <style>
                :host { display: block; width: 100%; height: 100%; min-height: 360px; color: #172620;
                    font: 14px system-ui, sans-serif; }
                * { box-sizing: border-box; }
                .widget { width: 100%; height: 100%; overflow: auto; padding: 22px; background: #fff;
                    border: 1px solid #e8eee9; border-radius: 20px; box-shadow: 0 8px 24px #263e3110; }
                .top, .device, .buttons, .section, .metrics, .map-row { display: flex; align-items: center;
                    justify-content: space-between; gap: 12px; }
                .eyebrow { color: #7a8a82; font-size: 10px; font-weight: 750; letter-spacing: .13em;
                    text-transform: uppercase; }
                h2 { margin: 5px 0 0; font-size: 22px; letter-spacing: -.04em; }
                .badge { flex: none; border-radius: 100px; background: #e9f5ee; color: #28774b;
                    padding: 7px 10px; font-size: 11px; font-weight: 700; }
                .device { justify-content: start; margin: 18px 0; padding: 14px; border-radius: 15px;
                    background: #f5f8f6; }
                .robot { position: relative; flex: none; width: 60px; height: 60px; border: 7px solid #fff;
                    border-radius: 50%; background: #d7e0da; box-shadow: 0 3px 8px #1e3c2820; }
                .robot:before { position: absolute; top: 5px; left: 16px; width: 16px; height: 16px;
                    border: 4px solid #9aaca1; border-radius: 50%; background: #eef4f0; content: ""; }
                .robot:after { position: absolute; bottom: 7px; left: 11px; width: 27px; height: 4px;
                    border-radius: 8px; background: #aab9af; content: ""; }
                .device-name { display: block; margin-bottom: 3px; font-size: 15px; font-weight: 700; }
                .muted, .section span { color: #718179; font-size: 11px; }
                .battery { margin-left: auto; color: #317b51; font-size: 19px; font-weight: 750;
                    text-align: right; white-space: nowrap; }
                .battery small { display: block; color: #829087; font-size: 10px; font-weight: 500; }
                .buttons { justify-content: start; flex-wrap: wrap; }
                button, select { border: 1px solid #e1e9e3; border-radius: 10px; background: #fff;
                    color: #25382c; font: inherit; }
                button { padding: 10px 13px; font-weight: 650; cursor: pointer; }
                button:disabled { cursor: default; opacity: .55; }
                button.primary { border-color: #267c4e; background: #267c4e; color: #fff; }
                .section { margin: 20px 0 9px; }
                .section strong { font-size: 13px; }
                .section span { text-align: right; }
                .modes, .rooms { display: flex; flex-wrap: wrap; gap: 7px; }
                .choice { display: inline-flex; align-items: center; gap: 6px; padding: 7px 10px;
                    border: 1px solid #e1e9e3; border-radius: 100px; color: #43564a; cursor: pointer;
                    font-size: 11px; }
                .choice.selected { border-color: #9ec9ad; background: #e9f5ee; color: #267c4e; }
                .choice input { margin: 0; accent-color: #267c4e; }
                .map-row { justify-content: start; flex-wrap: wrap; }
                select { flex: 1; min-width: 130px; padding: 9px 10px; }
                .current { display: inline-flex; align-items: center; gap: 7px; color: #267c4e;
                    font-size: 11px; font-weight: 650; }
                .dot { width: 8px; height: 8px; border-radius: 50%; background: #2e9a5d; }
                .metrics { align-items: stretch; }
                .metric { flex: 1; min-width: 0; padding: 11px; border: 1px solid #edf1ee;
                    border-radius: 11px; background: #f7f9f8; }
                .metric label { display: block; margin-bottom: 5px; color: #7e8d84; font-size: 10px; }
                .metric strong { font-size: 11px; }
                .warning, .error { color: #ad6d17; }
                .error { margin: 10px 0 0; color: #b3261e; font-size: 12px; }
                .note { margin: 13px 0 0; color: #9aa79f; font-size: 10px; }
                @media (max-width: 480px) {
                    .widget { padding: 16px; }
                    .metrics { align-items: stretch; flex-direction: column; }
                    .map-row { align-items: stretch; flex-direction: column; }
                    select { width: 100%; }
                }
            </style>
            <main class="widget">
                <header class="top">
                    <div><div class="eyebrow">Roborock</div><h2></h2></div>
                    <span class="badge"></span>
                </header>
                <section class="device">
                    <div class="robot" aria-hidden="true"></div>
                    <div><strong class="device-name"></strong><span class="muted state"></span></div>
                    <div class="battery"><span></span><small></small></div>
                </section>
                <div class="buttons">
                    <button class="primary start"></button>
                    <button class="pause"></button>
                    <button class="dock"></button>
                </div>
                <section>
                    <div class="section"><strong class="mode-title"></strong><span></span></div>
                    <div class="modes"></div>
                </section>
                <section>
                    <div class="section"><strong class="rooms-title"></strong><span></span></div>
                    <div class="map-row"><select aria-label="Map"></select><span class="current"><i class="dot"></i></span></div>
                    <div class="rooms"></div>
                </section>
                <section>
                    <div class="section"><strong class="station-title"></strong><span></span></div>
                    <div class="metrics"></div>
                </section>
                <div class="error" role="alert"></div>
                <p class="note"></p>
            </main>`;
        this.elements = Object.fromEntries([
            "h2", ".badge", ".device-name", ".state", ".battery span", ".battery small",
            ".start", ".pause", ".dock", ".mode-title", ".mode-title + span", ".modes",
            ".rooms-title", ".rooms-title + span", "select", ".current", ".rooms",
            ".station-title", ".station-title + span", ".metrics", ".error", ".note",
        ].map(selector => [selector, root.querySelector(selector)]));
        this.generation = 0;
        this.busy = false;
        this.selectedAreaIds = new Set();
        this.selectedMapId = null;
        this.data = null;
        this.elements["select"].addEventListener("change", () => {
            this.selectedMapId = Number(this.elements["select"].value);
            this.selectedAreaIds.clear();
            this.render();
        });
        this.elements[".start"].addEventListener("click", () => {
            void this.runAction("start", { areaIds: [...this.selectedAreaIds] });
        });
        this.elements[".pause"].addEventListener("click", () => {
            const action = this.data?.state === "Paused" ? "resume" : "pause";
            void this.runAction(action);
        });
        this.elements[".dock"].addEventListener("click", () => void this.runAction("dock"));
    }

    set socket(value) {
        this.connection = value;
        this.render();
    }

    set settings(value) {
        const instance = value?.instance;
        if (this.instance !== instance) {
            this.generation++;
            this.instance = instance;
            this.data = null;
            this.selectedAreaIds.clear();
            this.selectedMapId = null;
            this.render();
            if (this.isConnected) void this.refresh();
        }
    }

    connectedCallback() {
        this.timer = setInterval(() => void this.refresh(), 5000);
        void this.refresh();
    }

    disconnectedCallback() {
        this.generation++;
        clearInterval(this.timer);
    }

    get german() {
        return (this.connection?.systemLang || navigator.language || "").toLowerCase().startsWith("de");
    }

    text(key) {
        const labels = {
            title: ["Reinigungsübersicht", "Cleaning overview"],
            connected: ["Verbunden", "Connected"],
            disconnected: ["Nicht verbunden", "Disconnected"],
            start: ["▶  Reinigung starten", "▶  Start cleaning"],
            pause: ["Ⅱ  Pause", "Ⅱ  Pause"],
            resume: ["▶  Fortsetzen", "▶  Resume"],
            dock: ["⌂  Zur Station", "⌂  Return to dock"],
            mode: ["Reinigungsmodus", "Cleaning mode"],
            modeHelp: ["Modus wählen", "Select a mode"],
            rooms: ["Räume reinigen", "Clean rooms"],
            roomsHelp: ["Eine Karte pro Auftrag", "One map per job"],
            noMaps: ["Keine Karten verfügbar", "No maps available"],
            noRooms: ["Keine Räume verfügbar", "No rooms available"],
            currentRoom: ["Aktueller Raum", "Current room"],
            unknown: ["unbekannt", "unknown"],
            station: ["Station & Hinweise", "Dock & alerts"],
            deviceStatus: ["Gerätestatus", "Device status"],
            noWarnings: ["Keine bekannte Warnung", "No reported warning"],
            water: ["Wassertank prüfen", "Check water tank"],
            dirtyWater: ["Schmutzwassertank voll", "Dirty water tank full"],
            errorCode: ["Roboterfehler", "Robot error"],
            note: ["Funktionen und Rauminformationen hängen vom Gerät und seiner Schnittstelle ab.",
                "Features and room information depend on the device and its interface."],
            missingInstance: ["Adapter-Instanz konfigurieren", "Configure the adapter instance"],
            updateError: ["Status konnte nicht geladen werden", "Could not load status"],
        };
        return labels[key]?.[this.german ? 0 : 1] ?? key;
    }

    async refresh() {
        if (!this.connection || !this.instance) {
            this.render();
            return;
        }
        const generation = this.generation;
        try {
            const data = await this.connection.sendTo(this.instance, "getWidgetData", null);
            if (generation !== this.generation || !this.isConnected) return;
            if (!data || typeof data !== "object" || !Array.isArray(data.maps) || !Array.isArray(data.areas)) {
                throw new Error("Invalid widget data.");
            }
            this.data = data;
            if (!data.maps.some(map => map.mapId === this.selectedMapId)) {
                this.selectedMapId = data.currentMapId ?? data.maps[0]?.mapId ?? null;
                this.selectedAreaIds.clear();
            }
            this.errorMessage = "";
            this.render();
        } catch (_error) {
            if (generation !== this.generation) return;
            this.errorMessage = this.text("updateError");
            this.render();
        }
    }

    async runAction(action, parameters = {}) {
        if (this.busy || !this.connection || !this.instance) return;
        this.busy = true;
        this.errorMessage = "";
        this.render();
        try {
            const result = await this.connection.sendTo(this.instance, "runWidgetCommand", { action, ...parameters });
            if (result?.error) throw new Error(result.error);
            await this.refresh();
        } catch (error) {
            this.errorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.busy = false;
            this.render();
        }
    }

    addChoice(container, label, value, type, selected, onChange) {
        const choice = document.createElement("label");
        choice.className = `choice${selected ? " selected" : ""}`;
        const input = document.createElement("input");
        input.type = type;
        input.name = type === "radio" ? "roborock-clean-mode" : `roborock-area-${this.selectedMapId}`;
        input.value = String(value);
        input.checked = selected;
        input.disabled = this.busy;
        input.addEventListener("change", () => {
            choice.classList.toggle("selected", input.checked);
            onChange(input.checked);
        });
        const text = document.createElement("span");
        text.textContent = label;
        choice.append(input, text);
        container.append(choice);
    }

    render() {
        const e = this.elements;
        const data = this.data;
        e.h2.textContent = this.text("title");
        e[".badge"].textContent = data?.ready ? `● ${this.text("connected")}` : this.text("disconnected");
        e[".device-name"].textContent = data?.name || "Roborock";
        e[".state"].textContent = data?.state || this.text("unknown");
        e[".battery span"].textContent = Number.isFinite(data?.battery) ? `${Math.round(data.battery)} %` : "—";
        e[".battery small"].textContent = this.german ? "Akku" : "Battery";
        e[".start"].textContent = this.text("start");
        e[".start"].disabled = this.busy || !this.connection || !this.instance;
        e[".pause"].textContent = data?.state === "Paused" ? this.text("resume") : this.text("pause");
        e[".pause"].disabled = this.busy || !this.connection || !this.instance;
        e[".dock"].textContent = this.text("dock");
        e[".dock"].disabled = this.busy || !this.connection || !this.instance;

        e[".mode-title"].textContent = this.text("mode");
        e[".mode-title + span"].textContent = this.text("modeHelp");
        e[".modes"].replaceChildren();
        for (const mode of data?.modes || []) {
            this.addChoice(e[".modes"], mode.label, mode.index, "radio", mode.index === data.cleanMode,
                checked => { if (checked) void this.runAction("mode", { mode: mode.index }); });
        }

        e[".rooms-title"].textContent = this.text("rooms");
        e[".rooms-title + span"].textContent = this.text("roomsHelp");
        e["select"].replaceChildren();
        for (const map of data?.maps || []) {
            const option = document.createElement("option");
            option.value = String(map.mapId);
            option.textContent = map.name;
            option.selected = map.mapId === this.selectedMapId;
            e["select"].append(option);
        }
        e["select"].disabled = this.busy || !(data?.maps.length);
        e["select"].hidden = !(data?.maps.length);
        e[".current"].replaceChildren();
        const dot = document.createElement("i");
        dot.className = "dot";
        const currentText = document.createElement("span");
        currentText.textContent = `${this.text("currentRoom")}: ${data?.currentRoom || this.text("unknown")}`;
        e[".current"].append(dot, currentText);
        e[".current"].hidden = !data?.currentRoom;
        e[".rooms"].replaceChildren();
        const areas = (data?.areas || []).filter(area => area.mapId === this.selectedMapId);
        for (const area of areas) {
            this.addChoice(e[".rooms"], area.name, area.areaId, "checkbox", this.selectedAreaIds.has(area.areaId),
                checked => {
                    if (checked) this.selectedAreaIds.add(area.areaId);
                    else this.selectedAreaIds.delete(area.areaId);
                });
        }
        if (!data?.maps.length || !areas.length) {
            const empty = document.createElement("span");
            empty.className = "muted";
            empty.textContent = data?.maps.length ? this.text("noRooms") : this.text("noMaps");
            e[".rooms"].append(empty);
        }

        e[".station-title"].textContent = this.text("station");
        e[".station-title + span"].textContent = this.german ? "Geräteabhängig" : "Device-dependent";
        e[".metrics"].replaceChildren();
        const warnings = data?.warnings || [];
        const status = document.createElement("div");
        status.className = "metric";
        const statusLabel = document.createElement("label");
        statusLabel.textContent = this.text("deviceStatus");
        const statusValue = document.createElement("strong");
        statusValue.textContent = Number.isFinite(data?.errorCode) && data.errorCode !== 0
            ? `${this.text("errorCode")}: ${data.errorCode}`
            : this.text("noWarnings");
        if (Number.isFinite(data?.errorCode) && data.errorCode !== 0) statusValue.className = "warning";
        status.append(statusLabel, statusValue);
        e[".metrics"].append(status);
        for (const warning of warnings) {
            const metric = document.createElement("div");
            metric.className = "metric";
            const label = document.createElement("label");
            label.textContent = this.text("station");
            const value = document.createElement("strong");
            value.className = "warning";
            value.textContent = this.text(warning);
            metric.append(label, value);
            e[".metrics"].append(metric);
        }
        e[".error"].textContent = this.errorMessage || (!this.instance ? this.text("missingInstance") : "");
        e[".note"].textContent = this.text("note");
    }
}

if (!customElements.get("applehome-roborock-widget")) {
    customElements.define("applehome-roborock-widget", RoborockDashboardWidget);
}
