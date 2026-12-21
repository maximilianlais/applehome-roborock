class RoborockMapView extends HTMLElement {
    constructor() {
        super();
        const root = this.attachShadow({ mode: "open" });
        root.innerHTML = `
            <style>
                :host { display: block; width: 100%; height: 100%; font: inherit; color: inherit; }
                .map { width: 100%; max-width: 600px; height: calc(100% - 60px); display: flex;
                    align-items: center; justify-content: center; }
                img { max-width: 100%; max-height: 100%; }
                button { margin-top: 12px; padding: 8px 16px; cursor: pointer; font: inherit; }
                button:disabled { cursor: default; }
                .error { color: #c62828; }
            </style>
            <div class="map"><img alt="Roborock map" hidden></div>
            <button type="button"></button>
            <div class="error" role="alert"></div>`;
        this.image = root.querySelector("img");
        this.button = root.querySelector("button");
        this.error = root.querySelector(".error");
        this.button.addEventListener("click", () => void this.refresh());
        this.generation = 0;
        this.loading = false;
        this.updateButton();
    }

    set socket(value) {
        this.connection = value;
        this.updateButton();
    }

    set settings(value) {
        if (this.instance !== value?.instance) {
            this.generation++;
            this.instance = value?.instance;
            this.loading = false;
            this.image.hidden = true;
            this.image.removeAttribute("src");
            this.error.textContent = "";
        }
        this.updateButton();
    }

    connectedCallback() {
        this.updateButton();
    }

    disconnectedCallback() {
        this.generation++;
        this.loading = false;
    }

    updateButton() {
        const german = this.connection?.systemLang === "de";
        this.button.disabled = this.loading || !this.connection || !this.instance;
        this.button.textContent = this.loading
            ? german ? "Karte wird geladen…" : "Loading map…"
            : german ? "Karte aktualisieren" : "Refresh map";
    }

    async refresh() {
        if (this.loading || !this.connection || !this.instance) return;
        const generation = this.generation;
        this.loading = true;
        this.error.textContent = "";
        this.updateButton();
        try {
            const image = await this.connection.sendTo(this.instance, "getLiveMapImage", null);
            if (generation !== this.generation) return;
            if (typeof image !== "string" || !image.startsWith("data:image/svg+xml;base64,")) {
                throw new Error("Invalid map response");
            }
            this.image.src = image;
            this.image.hidden = false;
        } catch (error) {
            if (generation !== this.generation) return;
            const message = error instanceof Error ? error.message : String(error);
            this.error.textContent = this.connection?.systemLang === "de"
                ? `Karte konnte nicht geladen werden: ${message}`
                : `Could not load map: ${message}`;
        } finally {
            if (generation === this.generation) {
                this.loading = false;
                this.updateButton();
            }
        }
    }
}

if (!customElements.get("applehome-roborock-map")) {
    customElements.define("applehome-roborock-map", RoborockMapView);
}
