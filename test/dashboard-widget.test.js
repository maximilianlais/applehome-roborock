import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

function createWidget() {
    class Element {
        constructor() {
            this.children = [];
            this.listeners = {};
            this.value = "";
        }
        attachShadow() {
            const elements = new Map();
            return {
                append() {},
                querySelector(selector) {
                    if (!elements.has(selector)) {
                        const element = new Element();
                        if (selector === ".cycle-count") element.value = "1";
                        elements.set(selector, element);
                    }
                    return elements.get(selector);
                },
            };
        }
        addEventListener(type, listener) { this.listeners[type] = listener; }
        setAttribute() {}
        replaceChildren() { this.children = []; }
        append(...children) { this.children.push(...children); }
        get options() { return this.children; }
    }
    let Widget;
    runInNewContext(readFileSync(new URL("../admin/dashboard-widget.js", import.meta.url), "utf8"), {
        HTMLElement: Element,
        document: { createElement: () => new Element() },
        customElements: { get: () => undefined, define: (_name, component) => { Widget = component; } },
        navigator: { language: "de" },
    });
    return new Widget();
}

test("widget enables cycles for direct room cleaning and sends the selected count", () => {
    const widget = createWidget();
    widget.connection = {};
    widget.instance = "applehome-roborock.0";
    widget.data = {
        ready: true, roomRepeatsSupported: true, maps: [{ mapId: 0, name: "Home" }],
        areas: [{ areaId: 16, mapId: 0, name: "Kitchen" }], modes: [],
    };
    widget.selectedMapId = 0;
    widget.selectedAreaIds.add(16);
    widget.render();
    const select = widget.elements[".cycle-count"];
    assert.equal(select.disabled, false);
    assert.equal(widget.elements[".cycle-label"].textContent, "Reinigungsdurchgänge");
    select.value = "3";
    let request;
    widget.runAction = (action, parameters) => { request = { action, ...parameters }; };
    widget.elements[".start"].listeners.click();
    assert.equal(JSON.stringify(request), JSON.stringify({ action: "start", areaIds: [16], repeat: 3 }));

    widget.selectedAreaIds.clear();
    widget.render();
    assert.equal(select.disabled, true);
    assert.equal(select.value, "1");
    widget.selectedAreaIds.add(16);
    widget.data.roomRepeatsSupported = false;
    widget.render();
    assert.equal(select.disabled, true);
});
