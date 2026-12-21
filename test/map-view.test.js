import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

function createView() {
    const elements = {
        img: { hidden: true, removeAttribute() { this.src = ""; } },
        button: { addEventListener(_type, listener) { this.click = listener; } },
        ".error": { textContent: "" },
    };
    class Element {
        attachShadow() {
            return { querySelector: selector => elements[selector] };
        }
    }
    let View;
    runInNewContext(readFileSync(new URL("../admin/map-view.js", import.meta.url), "utf8"), {
        HTMLElement: Element,
        customElements: { get: () => undefined, define: (_name, component) => { View = component; } },
    });
    const view = new View();
    return { view, ...elements };
}

test("refreshes the displayed map again without changing instance settings", async () => {
    const { view, img, button } = createView();
    const calls = [];
    view.socket = {
        systemLang: "de",
        sendTo: async (...args) => {
            calls.push(args);
            return `data:image/svg+xml;base64,${calls.length}`;
        },
    };
    view.settings = { instance: "applehome-roborock.3" };
    assert.equal(button.textContent, "Karte aktualisieren");
    await view.refresh();
    assert.equal(img.src, "data:image/svg+xml;base64,1");
    await view.refresh();
    assert.equal(img.src, "data:image/svg+xml;base64,2");
    assert.equal(img.hidden, false);
    assert.deepEqual(calls, [
        ["applehome-roborock.3", "getLiveMapImage", null],
        ["applehome-roborock.3", "getLiveMapImage", null],
    ]);
});

test("reports invalid responses and permits retry", async () => {
    const { view, button, ".error": error } = createView();
    view.socket = { sendTo: async () => "timeout" };
    view.settings = { instance: "applehome-roborock.0" };
    await view.refresh();
    assert.match(error.textContent, /Could not load map/);
    assert.equal(button.disabled, false);
});

test("ignores a pending response after changing the instance", async () => {
    const { view, img, button } = createView();
    let respond;
    view.socket = { sendTo: () => new Promise(resolve => { respond = resolve; }) };
    view.settings = { instance: "applehome-roborock.0" };
    const pending = view.refresh();
    assert.equal(button.disabled, true);
    view.settings = { instance: "applehome-roborock.1" };
    respond("data:image/svg+xml;base64,old");
    await pending;
    assert.equal(img.hidden, true);
    assert.equal(button.disabled, false);
});
