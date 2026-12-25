class RoborockDashboardWidget extends HTMLElement {
    constructor() {
        super();
        const root = this.attachShadow({ mode: "open" });
        root.innerHTML = `
            <style>
                :host { --widget-surface: var(--mui-palette-background-paper, Canvas);
                    --widget-text: var(--mui-palette-text-primary, CanvasText);
                    --widget-muted: var(--mui-palette-text-secondary, GrayText);
                    --widget-border: var(--mui-palette-divider, color-mix(in srgb, CanvasText 14%, Canvas));
                    --widget-primary: var(--mui-palette-primary-main, #267c4e);
                    --widget-on-primary: var(--mui-palette-primary-contrastText, #fff);
                    --widget-subtle: var(--mui-palette-action-hover, color-mix(in srgb, var(--widget-text) 5%, var(--widget-surface)));
                    --widget-primary-soft: color-mix(in srgb, var(--widget-primary) 12%, var(--widget-surface));
                    display: block; width: 100%; height: 100%; min-height: 360px; color: var(--widget-text);
                    font-family: inherit; font-size: 14px; line-height: 1.45; container-type: inline-size;
                    color-scheme: inherit; }
                * { box-sizing: border-box; }
                [hidden] { display: none !important; }
                .widget { width: 100%; height: 100%; overflow: auto; padding: clamp(12px, 4cqw, 22px);
                    background: var(--widget-surface); border: 1px solid var(--widget-border);
                    border-radius: 14px; box-shadow: var(--mui-shadows-1, 0 1px 3px #0002); }
                .top, .device, .buttons, .section, .metrics, .map-row { display: flex; align-items: center;
                    justify-content: space-between; gap: 12px; }
                .eyebrow { color: var(--widget-muted); font-size: 10px; font-weight: 750; letter-spacing: .13em;
                    text-transform: uppercase; }
                h2 { margin: 5px 0 0; font-size: 22px; letter-spacing: -.04em; }
                .badge { flex: none; border-radius: 100px; background: var(--widget-primary-soft); color: var(--widget-primary);
                    padding: 7px 10px; font-size: 11px; font-weight: 700; }
                .device { justify-content: start; margin: 18px 0; padding: 14px; border-radius: 15px;
                    background: var(--widget-subtle); }
                .robot { position: relative; flex: none; width: 60px; height: 60px; border: 7px solid var(--widget-surface);
                    border-radius: 50%; background: var(--widget-primary-soft); box-shadow: var(--mui-shadows-1, 0 1px 3px #0002); }
                .robot:before { position: absolute; top: 5px; left: 16px; width: 16px; height: 16px;
                    border: 4px solid var(--widget-muted); border-radius: 50%; background: var(--widget-surface); content: ""; }
                .robot:after { position: absolute; bottom: 7px; left: 11px; width: 27px; height: 4px;
                    border-radius: 8px; background: var(--widget-muted); content: ""; }
                .device-name { display: block; margin-bottom: 3px; font-size: 15px; font-weight: 700; }
                .muted, .section span { color: var(--widget-muted); font-size: 11px; }
                .battery { margin-left: auto; color: var(--widget-primary); font-size: 19px; font-weight: 750;
                    text-align: right; white-space: nowrap; }
                .battery small { display: block; color: var(--widget-muted); font-size: 10px; font-weight: 500; }
                .buttons { justify-content: start; flex-wrap: wrap; }
                button, select { border: 1px solid var(--widget-border); border-radius: 10px;
                    background: var(--widget-surface); color: var(--widget-text); font: inherit; }
                button { padding: 10px 13px; font-weight: 650; cursor: pointer; transition: background-color .15s ease; }
                button:disabled { cursor: default; opacity: .55; }
                button:not(.primary):not(.room-button):not(:disabled):hover { background: var(--widget-subtle); }
                button.primary:not(:disabled):hover, .room-button:not(:disabled):hover { filter: brightness(.92); }
                button:focus-visible, select:focus-visible, .room-option:focus-within {
                    outline: 2px solid var(--widget-primary); outline-offset: 2px; }
                button.primary { border-color: var(--widget-primary); background: var(--widget-primary); color: var(--widget-on-primary); }
                .section { margin: 20px 0 9px; }
                .section strong { font-size: 13px; }
                .section span { text-align: right; }
                .mode-fields { display: flex; gap: 9px; }
                .mode-control { display: grid; flex: 1; gap: 5px; min-width: 0; color: var(--widget-muted); font-size: 10px; }
                .mode-fields select { width: 100%; }
                .room-button { border-color: var(--widget-primary); background: var(--widget-primary); color: var(--widget-on-primary); }
                .room-summary { margin-top: 6px; }
                .cycle-control { margin-top: 10px; }
                .map-row { justify-content: start; flex-wrap: wrap; }
                select { flex: 1; min-width: 130px; padding: 9px 10px; }
                .current { display: inline-flex; align-items: center; gap: 7px; color: var(--widget-primary);
                    font-size: 11px; font-weight: 650; }
                .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--widget-primary); }
                dialog { width: min(440px, calc(100% - 32px)); max-width: 440px; max-height: 85%; padding: 0;
                    border: 1px solid var(--widget-border); border-radius: 14px; background: var(--widget-surface);
                    color: var(--widget-text); box-shadow: var(--mui-shadows-24, 0 20px 70px #0003); font: inherit; }
                dialog::backdrop { background: rgb(0 0 0 / 32%); }
                .dialog-content { padding: 20px; }
                .dialog-head, .dialog-foot { display: flex; align-items: center;
                    justify-content: space-between; gap: 10px; }
                .dialog-head strong { font-size: 16px; }
                .dialog-map { margin-top: 16px; }
                .map-hint { margin: 8px 0; color: var(--widget-muted); font-size: 11px; }
                .map-frame { position: relative; display: grid; max-width: 100%;
                    margin-top: 12px; overflow: hidden; place-items: center; border-radius: 12px;
                    background: var(--widget-subtle); touch-action: manipulation; }
                .map-frame img, .map-frame canvas { position: absolute; inset: 0; display: block;
                    width: 100%; height: 100%; }
                .map-frame img { object-fit: fill; }
                .map-frame canvas { pointer-events: none; }
                .dialog-rooms { display: grid; gap: 4px; max-height: 42vh; overflow: auto; margin: 14px 0 18px; }
                .room-option { display: flex; align-items: center; gap: 10px; padding: 10px;
                    border: 1px solid var(--widget-border); border-radius: 10px; background: var(--widget-surface); cursor: pointer; }
                .room-option:hover { background: var(--widget-subtle); }
                .room-option input { width: 17px; height: 17px; accent-color: var(--widget-primary); }
                .dialog-foot { justify-content: flex-end; }
                .dialog-foot button { padding: 9px 12px; }
                .metrics { align-items: stretch; }
                .metric { flex: 1; min-width: 0; padding: 11px; border: 1px solid var(--widget-border);
                    border-radius: 11px; background: var(--widget-subtle); }
                .metric label { display: block; margin-bottom: 5px; color: var(--widget-muted); font-size: 10px; }
                .metric strong { font-size: 11px; }
                .warning { color: var(--mui-palette-warning-main, #ad6d17); }
                .error { margin: 10px 0 0; color: var(--mui-palette-error-main, #b3261e); font-size: 12px; }
                .note { margin: 13px 0 0; color: var(--widget-muted); font-size: 10px; }
                @container (max-width: 480px) {
                    .widget { padding: clamp(12px, 4cqw, 16px); }
                    .metrics { align-items: stretch; flex-direction: column; }
                    .mode-fields { flex-direction: column; }
                    .map-row { align-items: stretch; flex-direction: column; }
                    .current { align-self: flex-start; }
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
                    <div class="mode-fields">
                        <label class="mode-control"><span class="type-label"></span><select class="clean-type" aria-label="Cleaning type"></select></label>
                        <label class="mode-control suction-control"><span class="suction-label"></span><select class="suction-level" aria-label="Suction level"></select></label>
                    </div>
                </section>
                <section>
                    <div class="section"><strong class="rooms-title"></strong><span></span></div>
                    <div class="map-row">
                        <button class="room-button"></button>
                        <span class="current"><i class="dot"></i></span>
                    </div>
                    <div class="muted room-summary"></div>
                    <label class="mode-control cycle-control"><span class="cycle-label"></span>
                        <select class="cycle-count"><option value="1">1×</option><option value="2">2×</option><option value="3">3×</option></select>
                    </label>
                    <div class="muted cycle-help"></div>
                </section>
                <section>
                    <div class="section"><strong class="station-title"></strong><span></span></div>
                    <div class="metrics"></div>
                </section>
                <div class="error" role="alert"></div>
                <p class="note"></p>
            </main>`;
        const dialog = document.createElement("dialog");
        dialog.className = "room-dialog";
        dialog.innerHTML = `
            <div class="dialog-content">
                <div class="dialog-head"><strong class="dialog-title"></strong><button class="dialog-close" type="button" aria-label="Close">×</button></div>
                <select class="dialog-map" aria-label="Map"></select>
                <p class="map-hint"></p>
                <div class="map-frame" role="application" aria-label="Tap a room on the map to select it" hidden>
                    <img alt="Roborock room map" draggable="false">
                    <canvas aria-hidden="true"></canvas>
                </div>
                <div class="dialog-rooms"></div>
                <div class="dialog-foot"><button class="dialog-cancel" type="button"></button><button class="primary dialog-apply" type="button"></button></div>
            </div>`;
        root.append(dialog);
        this.elements = Object.fromEntries([
            "h2", ".badge", ".device-name", ".state", ".battery span", ".battery small",
            ".start", ".pause", ".dock", ".mode-title", ".mode-title + span", ".clean-type",
            ".suction-level", ".type-label", ".suction-label", ".rooms-title", ".rooms-title + span",
            ".suction-control", ".room-button", ".room-summary", ".cycle-label", ".cycle-count", ".cycle-help",
            ".current", ".dialog-title", ".dialog-close", ".dialog-map", ".dialog-rooms",
            ".dialog-cancel", ".dialog-apply", ".map-hint", ".map-frame", ".map-frame img", ".map-frame canvas",
            ".station-title", ".station-title + span", ".metrics", ".error", ".note",
        ].map(selector => [selector, root.querySelector(selector)]));
        this.generation = 0;
        this.busy = false;
        this.selectedAreaIds = new Set();
        this.selectedMapId = null;
        this.draftAreaIds = new Set();
        this.draftMapId = null;
        this.data = null;
        this.mapData = null;
        this.mapRequestGeneration = 0;
        this.mapError = "";
        this.mapLoading = false;
        this.dialog = dialog;
        this.elements[".clean-type"].addEventListener("change", () => void this.updateCleaningMode());
        this.elements[".suction-level"].addEventListener("change", () => void this.updateCleaningMode());
        this.elements[".room-button"].addEventListener("click", () => this.openRoomDialog());
        this.elements[".dialog-map"].addEventListener("change", () => {
            this.draftMapId = Number(this.elements[".dialog-map"].value);
            this.draftAreaIds.clear();
            this.mapData = null;
            this.mapError = "";
            this.renderRoomDialog();
            void this.loadWidgetMap();
        });
        this.elements[".dialog-close"].addEventListener("click", () => dialog.close());
        this.elements[".dialog-cancel"].addEventListener("click", () => dialog.close());
        dialog.addEventListener("close", () => {
            this.mapRequestGeneration++;
            this.mapLoading = false;
        });
        this.elements[".map-frame"].addEventListener("click", event => this.selectRoomAtPoint(event));
        this.elements[".dialog-apply"].addEventListener("click", () => {
            this.selectedMapId = this.draftMapId;
            this.selectedAreaIds = new Set(this.draftAreaIds);
            dialog.close();
            this.render();
        });
        this.elements[".start"].addEventListener("click", () => {
            void this.runAction("start", {
                areaIds: [...this.selectedAreaIds],
                repeat: Number(this.elements[".cycle-count"].value),
            });
        });
        this.elements[".pause"].addEventListener("click", () => {
            const action = this.data?.state === "Paused" ? "resume" : "pause";
            void this.runAction(action);
        });
        this.elements[".dock"].addEventListener("click", () => void this.runAction("dock"));
        this.resizeHandler = () => {
            if (this.dialog.open && this.mapData) this.renderRoomDialog();
        };
    }

    set socket(value) {
        this.connection = value;
        this.render();
    }

    set settings(value) {
        const instance = value?.instance;
        if (this.instance !== instance) {
            this.generation++;
            this.mapRequestGeneration++;
            this.instance = instance;
            this.data = null;
            this.dataSignature = null;
            this.mapData = null;
            this.mapError = "";
            this.mapLoading = false;
            this.errorMessage = "";
            this.selectedAreaIds.clear();
            this.selectedMapId = null;
            this.render();
            if (this.isConnected) void this.refresh();
        }
    }

    connectedCallback() {
        window.addEventListener("resize", this.resizeHandler);
        this.timer = setInterval(() => void this.refresh(), 5000);
        void this.refresh();
    }

    disconnectedCallback() {
        this.generation++;
        this.mapRequestGeneration++;
        clearInterval(this.timer);
        window.removeEventListener("resize", this.resizeHandler);
        if (this.dialog.open) this.dialog.close();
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
            mode: ["Reinigungsart", "Cleaning type"],
            modeHelp: ["Geräteabhängig", "Device-dependent"],
            typeLabel: ["Art", "Type"],
            vacuum: ["Saugen", "Vacuum"],
            mop: ["Wischen", "Mop"],
            vacuumMop: ["Saugen und Wischen", "Vacuum and mop"],
            suction: ["Saugstufe", "Suction level"],
            quiet: ["Leise", "Quiet"],
            balanced: ["Ausgeglichen", "Balanced"],
            turbo: ["Turbo", "Turbo"],
            max: ["Max", "Max"],
            rooms: ["Räume reinigen", "Clean rooms"],
            roomsHelp: ["Eine Karte pro Auftrag", "One map per job"],
            chooseRooms: ["Räume auswählen", "Select rooms"],
            touchRoom: ["Tippe auf der Karte auf einen Raum, um ihn auszuwählen.", "Tap a room on the map to select it."],
            mapOnlyActive: ["Die Karte kann nur für das aktuell aktive Stockwerk geladen werden. Räume bleiben unten auswählbar.",
                "Only the currently active floor can be shown on the map. You can still select rooms below."],
            mapUnavailable: ["Karte nicht verfügbar. Räume können unten ausgewählt werden.",
                "Map unavailable. You can select rooms below."],
            mapLoading: ["Karte wird geladen…", "Loading map…"],
            mapEmptyTap: ["Tippe auf einen eingefärbten Raum.", "Tap a colored room area."],
            noRoomsSelected: ["Keine Räume ausgewählt · komplette Reinigung", "No rooms selected · full clean"],
            cycles: ["Reinigungsdurchgänge", "Cleaning passes"],
            cyclesHelp: ["Für mehrere Durchgänge Räume auswählen und direkt bei Roborock anmelden.",
                "Select rooms and use direct Roborock login for multiple passes."],
            applyRooms: ["Auswahl übernehmen", "Apply selection"],
            cancel: ["Abbrechen", "Cancel"],
            close: ["Schließen", "Close"],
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
            Stopped: ["Bereit", "Ready"],
            Cleaning: ["Reinigt", "Cleaning"],
            Paused: ["Pausiert", "Paused"],
            Error: ["Fehler", "Error"],
            "Returning to dock": ["Fährt zur Station", "Returning to dock"],
            Charging: ["Lädt", "Charging"],
            Docked: ["An der Station", "Docked"],
            "Emptying dust bin": ["Entleert den Staubbehälter", "Emptying dust bin"],
            "Cleaning mop": ["Reinigt den Mopp", "Cleaning mop"],
            "Updating maps": ["Aktualisiert Karten", "Updating maps"],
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
            const signature = JSON.stringify(data);
            const changed = signature !== this.dataSignature;
            const hadError = Boolean(this.errorMessage);
            this.data = data;
            this.dataSignature = signature;
            if (!data.maps.some(map => map.mapId === this.selectedMapId)) {
                this.selectedMapId = data.currentMapId ?? data.maps[0]?.mapId ?? null;
                this.selectedAreaIds.clear();
            }
            const availableAreaIds = new Set(data.areas
                .filter(area => area.mapId === this.selectedMapId)
                .map(area => area.areaId));
            this.selectedAreaIds = new Set([...this.selectedAreaIds].filter(areaId => availableAreaIds.has(areaId)));
            this.errorMessage = "";
            if (changed || hadError) this.render();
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

    render() {
        const e = this.elements;
        const data = this.data;
        e.h2.textContent = this.text("title");
        e[".badge"].textContent = data?.ready ? `● ${this.text("connected")}` : this.text("disconnected");
        e[".device-name"].textContent = data?.name || "Roborock";
        e[".state"].textContent = data?.state ? this.text(data.state) : this.text("unknown");
        e[".battery span"].textContent = Number.isFinite(data?.battery) ? `${Math.round(data.battery)} %` : "—";
        e[".battery small"].textContent = this.german ? "Akku" : "Battery";
        e[".start"].textContent = this.text("start");
        e[".start"].disabled = this.busy || !this.connection || !this.instance || !data?.ready;
        e[".pause"].textContent = data?.state === "Paused" ? this.text("resume") : this.text("pause");
        e[".pause"].disabled = this.busy || !this.connection || !this.instance || !data?.ready;
        e[".dock"].textContent = this.text("dock");
        e[".dock"].disabled = this.busy || !this.connection || !this.instance || !data?.ready;

        e[".mode-title"].textContent = this.text("mode");
        e[".mode-title + span"].textContent = this.text("modeHelp");
        e[".type-label"].textContent = this.text("typeLabel");
        e[".suction-label"].textContent = this.text("suction");
        e[".clean-type"].setAttribute("aria-label", this.text("mode"));
        e[".suction-level"].setAttribute("aria-label", this.text("suction"));
        this.renderCleaningTypes();

        e[".rooms-title"].textContent = this.text("rooms");
        e[".rooms-title + span"].textContent = this.text("roomsHelp");
        const selectedMap = data?.maps.find(map => map.mapId === this.selectedMapId);
        const selectedRooms = (data?.areas || []).filter(area => this.selectedAreaIds.has(area.areaId));
        e[".room-button"].textContent = `${this.text("chooseRooms")} · ${selectedRooms.length}`;
        e[".room-button"].disabled = this.busy || !(data?.maps.length);
        e[".room-summary"].textContent = selectedRooms.length
            ? `${selectedMap?.name || ""} · ${selectedRooms.map(area => area.name).join(", ")}`
            : this.text("noRoomsSelected");
        e[".cycle-label"].textContent = this.text("cycles");
        e[".cycle-count"].setAttribute("aria-label", this.text("cycles"));
        const cyclesAvailable = Boolean(data?.ready && data?.roomRepeatsSupported && selectedRooms.length);
        e[".cycle-count"].disabled = this.busy || !cyclesAvailable;
        if (!cyclesAvailable) e[".cycle-count"].value = "1";
        e[".cycle-help"].textContent = cyclesAvailable ? "" : this.text("cyclesHelp");
        e[".current"].replaceChildren();
        const dot = document.createElement("i");
        dot.className = "dot";
        const currentText = document.createElement("span");
        currentText.textContent = `${this.text("currentRoom")}: ${data?.currentRoom || this.text("unknown")}`;
        e[".current"].append(dot, currentText);
        e[".current"].hidden = !data?.currentRoom && !["Cleaning", "Paused"].includes(data?.state);

        e[".station-title"].textContent = this.text("station");
        e[".station-title + span"].textContent = this.german ? "Geräteabhängig" : "Device-dependent";
        e[".metrics"].replaceChildren();
        const warnings = data?.warnings || [];
        const status = document.createElement("div");
        status.className = "metric";
        const statusLabel = document.createElement("label");
        statusLabel.textContent = this.text("deviceStatus");
        const statusValue = document.createElement("strong");
        statusValue.textContent = Number.isFinite(data?.errorCode)
            ? data.errorCode === 0 ? this.text("noWarnings") : `${this.text("errorCode")}: ${data.errorCode}`
            : this.text("unknown");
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
        if (this.dialog.open) this.renderRoomDialog();
    }

    renderCleaningTypes() {
        const data = this.data;
        const modes = new Set((data?.modes || []).map(mode => mode.index));
        const typeSelect = this.elements[".clean-type"];
        const suctionSelect = this.elements[".suction-level"];
        const types = [
            { value: "vacuum", label: this.text("vacuum"), indices: [0, 3, 4, 5, 6] },
            { value: "mop", label: this.text("mop"), indices: [1] },
            { value: "vacuum-mop", label: this.text("vacuumMop"), indices: [2] },
        ];
        const currentMode = data?.cleanMode;
        const currentType = currentMode === 1 ? "mop" : currentMode === 2 ? "vacuum-mop" : "vacuum";
        typeSelect.replaceChildren();
        for (const type of types.filter(item => item.indices.some(index => modes.has(index)))) {
            const option = document.createElement("option");
            option.value = type.value;
            option.textContent = type.label;
            option.selected = type.value === currentType;
            typeSelect.append(option);
        }
        typeSelect.disabled = this.busy || !this.connection || !this.instance || !data?.ready || !typeSelect.options.length;

        const suctionModes = [
            { index: 3, label: this.text("quiet") },
            { index: 4, label: this.text("balanced") },
            { index: 5, label: this.text("turbo") },
            { index: 6, label: this.text("max") },
        ].filter(mode => modes.has(mode.index));
        suctionSelect.replaceChildren();
        for (const mode of suctionModes) {
            const option = document.createElement("option");
            option.value = String(mode.index);
            option.textContent = mode.label;
            option.selected = currentMode === mode.index ||
                ![3, 4, 5, 6].includes(currentMode) && mode.index === 4;
            suctionSelect.append(option);
        }
        this.elements[".suction-control"].hidden = typeSelect.value !== "vacuum";
        suctionSelect.disabled = this.busy || !this.connection || !this.instance || !data?.ready ||
            typeSelect.value !== "vacuum" || !suctionModes.length;
    }

    async updateCleaningMode() {
        if (this.busy) return;
        const type = this.elements[".clean-type"].value;
        const mode = type === "mop" ? 1 : type === "vacuum-mop" ? 2 : Number(this.elements[".suction-level"].value);
        await this.runAction("mode", { mode });
    }

    openRoomDialog() {
        if (!this.data?.maps.length || this.busy) return;
        const activeMapIsAvailable = this.data.maps.some(map => map.mapId === this.data.currentMapId);
        this.draftMapId = activeMapIsAvailable ? this.data.currentMapId : this.selectedMapId ?? this.data.maps[0].mapId;
        this.draftAreaIds = new Set([...this.selectedAreaIds].filter(areaId =>
            this.data.areas.some(area => area.areaId === areaId && area.mapId === this.draftMapId)));
        this.mapData = null;
        this.mapError = "";
        this.renderRoomDialog();
        this.dialog.showModal();
        void this.loadWidgetMap();
    }

    async loadWidgetMap() {
        const generation = ++this.mapRequestGeneration;
        const mapId = this.draftMapId;
        this.mapLoading = true;
        this.mapError = "";
        this.renderRoomDialog();
        try {
            const result = await this.connection.sendTo(this.instance, "getWidgetMap", { mapId });
            if (generation !== this.mapRequestGeneration || !this.dialog.open) return;
            if (result?.error) throw new Error(result.error);
            if (!result || result.mapId !== mapId || typeof result.image !== "string" ||
                !result.image.startsWith("data:image/svg+xml;base64,") ||
                !Number.isInteger(result.width) || !Number.isInteger(result.height) ||
                !Number.isInteger(result.mapWidth) || !Number.isInteger(result.mapHeight) ||
                typeof result.segments !== "string") {
                throw new Error("Invalid room map response.");
            }
            const segments = Uint8Array.from(atob(result.segments), character => character.charCodeAt(0));
            if (segments.length !== result.width * result.height || segments.length > 512 * 512) {
                throw new Error("Invalid room selection data.");
            }
            this.mapData = { ...result, segmentMask: segments };
            this.mapError = "";
        } catch (_error) {
            if (generation !== this.mapRequestGeneration || !this.dialog.open) return;
            this.mapData = null;
            this.mapError = this.data?.currentMapId === mapId ? this.text("mapUnavailable") : this.text("mapOnlyActive");
        } finally {
            if (generation === this.mapRequestGeneration && this.dialog.open) {
                this.mapLoading = false;
                this.renderRoomDialog();
            }
        }
    }

    selectRoomAtPoint(event) {
        const map = this.mapData;
        if (!map || map.mapId !== this.draftMapId) return;
        const bounds = this.elements[".map-frame"].getBoundingClientRect();
        const x = Math.floor((event.clientX - bounds.left) / bounds.width * map.width);
        const displayedY = Math.floor((event.clientY - bounds.top) / bounds.height * map.height);
        const y = map.height - 1 - displayedY;
        if (x < 0 || y < 0 || x >= map.width || y >= map.height) return;
        const segmentId = map.segmentMask[y * map.width + x];
        const area = this.data.areas.find(item => item.mapId === map.mapId && item.segmentId === segmentId);
        if (!area) {
            this.mapError = this.text("mapEmptyTap");
            this.renderRoomDialog();
            return;
        }
        this.mapError = "";
        if (this.draftAreaIds.has(area.areaId)) this.draftAreaIds.delete(area.areaId);
        else this.draftAreaIds.add(area.areaId);
        this.renderRoomDialog();
    }

    renderMapSelection() {
        const mapFrame = this.elements[".map-frame"];
        const image = this.elements[".map-frame img"];
        const canvas = this.elements[".map-frame canvas"];
        const hint = this.elements[".map-hint"];
        const map = this.mapData;
        const areasForMap = this.data?.areas.filter(area => area.mapId === this.draftMapId) || [];
        const displayAvailable = map && map.mapId === this.draftMapId;
        mapFrame.hidden = !displayAvailable;
        if (displayAvailable) image.src = map.image;
        else image.removeAttribute("src");
        image.alt = `${this.data.maps.find(item => item.mapId === this.draftMapId)?.name || "Roborock"} room map`;
        mapFrame.style.aspectRatio = displayAvailable ? `${map.mapWidth} / ${map.mapHeight}` : "";
        if (displayAvailable) {
            const parent = mapFrame.parentElement;
            const parentStyle = getComputedStyle(parent);
            const availableWidth = parent.clientWidth -
                parseFloat(parentStyle.paddingLeft) - parseFloat(parentStyle.paddingRight);
            const scale = Math.min(availableWidth / map.mapWidth, window.innerHeight * 0.42 / map.mapHeight);
            mapFrame.style.width = `${Math.floor(map.mapWidth * scale)}px`;
            mapFrame.style.height = `${Math.floor(map.mapHeight * scale)}px`;
        }
        hint.textContent = this.mapLoading ? this.text("mapLoading")
            : displayAvailable ? this.mapError || this.text("touchRoom")
                : this.mapError || (areasForMap.length ? this.text("mapOnlyActive") : this.text("noRooms"));
        if (!displayAvailable) return;

        canvas.width = map.width;
        canvas.height = map.height;
        const context = canvas.getContext("2d");
        context.clearRect(0, 0, map.width, map.height);
        context.fillStyle = getComputedStyle(this).getPropertyValue("--widget-primary").trim();
        context.fillRect(0, 0, 1, 1);
        const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
        context.clearRect(0, 0, 1, 1);
        const selectedSegments = new Set(areasForMap
            .filter(area => this.draftAreaIds.has(area.areaId))
            .map(area => area.segmentId));
        const pixels = context.createImageData(map.width, map.height);
        for (let y = 0; y < map.height; y++) {
            for (let x = 0; x < map.width; x++) {
                if (selectedSegments.has(map.segmentMask[y * map.width + x])) {
                    const displayY = map.height - 1 - y;
                    const offset = (displayY * map.width + x) * 4;
                    pixels.data[offset] = red;
                    pixels.data[offset + 1] = green;
                    pixels.data[offset + 2] = blue;
                    pixels.data[offset + 3] = 110;
                }
            }
        }
        context.putImageData(pixels, 0, 0);
    }

    renderRoomDialog() {
        const e = this.elements;
        e[".dialog-title"].textContent = this.text("chooseRooms");
        e[".dialog-close"].setAttribute("aria-label", this.text("close"));
        e[".dialog-map"].replaceChildren();
        for (const map of this.data?.maps || []) {
            const option = document.createElement("option");
            option.value = String(map.mapId);
            option.textContent = map.name;
            option.selected = map.mapId === this.draftMapId;
            e[".dialog-map"].append(option);
        }
        e[".dialog-map"].disabled = this.busy || !(this.data?.maps.length);
        e[".dialog-rooms"].replaceChildren();
        const areas = (this.data?.areas || []).filter(area => area.mapId === this.draftMapId);
        if (areas.length) {
            for (const area of areas) {
                const label = document.createElement("label");
                label.className = "room-option";
                const input = document.createElement("input");
                input.type = "checkbox";
                input.value = String(area.areaId);
                input.checked = this.draftAreaIds.has(area.areaId);
                input.disabled = this.busy;
                input.addEventListener("change", () => {
                    if (input.checked) this.draftAreaIds.add(area.areaId);
                    else this.draftAreaIds.delete(area.areaId);
                });
                const name = document.createElement("span");
                name.textContent = area.name;
                label.append(input, name);
                e[".dialog-rooms"].append(label);
            }
        } else {
            const empty = document.createElement("span");
            empty.className = "muted";
            empty.textContent = this.text(this.data?.maps.length ? "noRooms" : "noMaps");
            e[".dialog-rooms"].append(empty);
        }
        e[".dialog-cancel"].textContent = this.text("cancel");
        e[".dialog-apply"].textContent = this.text("applyRooms");
        e[".dialog-apply"].disabled = this.busy;
        this.renderMapSelection();
    }
}

if (!customElements.get("applehome-roborock-widget")) {
    customElements.define("applehome-roborock-widget", RoborockDashboardWidget);
}
