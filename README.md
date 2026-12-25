# ioBroker Apple Home Roborock

[Deutsch](#deutsch) | [English](#english)

## Deutsch

Eine eigenständige Matter-Bridge, die einen Roborock-Saugroboter als native Saugroboter-Kachel in Apple Home bereitstellt. Der Adapter nutzt `ioBroker.roborock` für den Kontozugriff, Statusmeldungen und Befehle; `ioBroker.matter` wird nicht benötigt.

### Voraussetzungen und Installation

- Node.js ab Version 22.19.0 auf dem ioBroker-Host.
- Für direkte Anmeldung: ein Roborock-Konto. Alternativ: ein installierter `ioBroker.roborock`-Adapter, der mit dem Konto verbunden ist.

Auf dem angegebenen ioBroker-Host installieren:

```sh
iobroker url https://github.com/maximilianlais/applehome-roborock applehome-roborock --host raspberrypi --debug
```

`raspberrypi` gegebenenfalls durch den eigenen Hostnamen ersetzen. Der explizite Adaptername `applehome-roborock` stellt sicher, dass ioBroker das npm-Paket `iobroker.applehome-roborock` im Installationsverzeichnis `node_modules/iobroker.applehome-roborock` sucht. Die npm-Warnungen zu Installationsskripten sind davon getrennt zu prüfen; Fehler 25 allein belegt nicht, dass sie die Ursache sind.

Falls nach der Installation noch keine Instanz vorhanden ist, diese in der ioBroker-Admin-Oberfläche hinzufügen.

### Einrichtung

Für die direkte Roborock-Anmeldung `Roborock authentication` auf `Direct Roborock login (email/password)` setzen und E-Mail, Passwort sowie Region eintragen. Über `Test Roborock login` lassen sich die Zugangsdaten prüfen. Falls Roborock eine Zwei-Schritt-Bestätigung verlangt, den per E-Mail erhaltenen sechsstelligen Code ins temporäre Codefeld eintragen und den Login erneut testen. Danach wird die Geräteliste in `Roborock device` geladen und die DUID kann ausgewählt werden. Die erfolgreiche Roborock-Sitzung wird verschlüsselt lokal gespeichert, damit der Adapter sie nach einem Neustart weiterverwenden kann; der Bestätigungscode selbst wird nicht gespeichert. Alternativ kann `Existing ioBroker.roborock adapter` gewählt werden; dann sind weiterhin `Roborock adapter instance` und `DUID` erforderlich.

1. Bei direkter Anmeldung die Roborock-Zugangsdaten und Region eintragen, den Login testen und gegebenenfalls den per E-Mail erhaltenen Bestätigungscode eingeben. Anschließend den Roboter aus der Geräteliste auswählen. Im Adapter-Modus stattdessen die Roborock-Instanz (zum Beispiel `roborock.0`) und die DUID aus `Devices.<DUID>` eintragen.
2. Den Matter-Port `5540` beibehalten, sofern er auf diesem Host nicht bereits verwendet wird. Bei Bedarf einen festen Setup-Passcode und Discriminator setzen, um die Einrichtung nach einem Neustart zu wiederholen.
3. Den Adapter starten und im Tab `Matter` den QR-Code mit Apple Home scannen oder den manuellen Setup-Code eingeben. Dort wird auch der Verbindungsstatus der Matter-Controller angezeigt.

Ein unter `Name shown in Apple Home` eingetragener Name wird nach dem Adapterneustart als Matter-Knotenname gesetzt (maximal 32 UTF-8-Bytes). Bleibt das Feld leer, wird ein vom Matter-Controller gespeicherter Name nicht überschrieben. Apple Home kann einen eigenen Anzeigenamen beibehalten; diesen gegebenenfalls direkt in Apple Home ändern.

Die Matter-Softwareversion entspricht der Adapterversion; die Anzeige in Apple Home hängt vom Controller ab.

Die Ladezustandsübersetzung behandelt Roborock-Status 100 wie im Referenzprojekt als voll geladen. Fehlt der Akkustand, meldet die Bridge den Batteriestatus als unbekannt; während des Ladens wird die Restzeit anhand von drei Minuten pro Prozentpunkt geschätzt.

Für Diagnoseausgaben den Schalter `Enable debug logging` auf der Einstellungsseite `Debug` aktivieren, speichern und den Adapter neu starten. Die Meldungen erscheinen mit dem Präfix `[Diagnostics]` auf Protokolllevel `info`; das Instanz-Loglevel und der Protokollfilter müssen `info` anzeigen. Das Protokoll enthält geänderte Roborock-Statusfelder, Matter-Zustände einschließlich Akku und Ladezustand sowie Befehle und deren Übersetzung. Sensible Felder werden maskiert und große Werte gekürzt; vor dem Weitergeben des Protokolls persönliche Angaben prüfen.

Die Bridge stellt einen Matter-Endpunkt `RoboticVacuumCleaner` mit Betriebs- und Reinigungsstatus, Start/Stopp, Pause/Fortsetzen, Rückkehr zur Ladestation, Reinigungsmodi und Akkustatus bereit. Wenn der Roborock-Adapter Raumzustände angelegt hat, können auch Karten und Räume ausgewählt werden. Die Raumliste basiert auf den booleschen Zuständen `Devices.<DUID>.floors.<mapId>.<segmentId>`.

Bei direkter Anmeldung zeigt der Tab `Map` nach einem Klick auf `Karte aktualisieren` die aktuelle Roborock-V1-Karte vertikal gespiegelt mit der Roboterposition als rotem Punkt. Derselbe Knopf lädt die Karte erneut. Die Kartenansicht benötigt ioBroker Admin ab 8.3.27. Die Karte enthält private Grundrissdaten und wird nicht dauerhaft gespeichert.

Antwortet der Roboter mit `retry`, wiederholt die Bridge den Kartenabruf bis zu zweimal. Bleibt die Meldung bestehen, die Netzwerkverbindung des Roboters prüfen und den Abruf später erneut versuchen.

Während der Reinigung wird die Karte regelmäßig direkt vom Roboter abgerufen. Liegt seine Position eindeutig in einem bekannten Segment der aktiven Karte, meldet die Bridge den Raum als aktuellen Matter-Raum und bei ausgewählten Räumen als in Bearbeitung. Ein Raum wird nicht allein durch Verlassen als abgeschlossen markiert. Ist keine eindeutige oder aktuelle Position verfügbar, bleibt der aktuelle Raum unbekannt. Die Live-Kartenfunktion setzt die direkte Anmeldung und eine V1-Kartenantwort voraus; im Adaptermodus ist sie nicht verfügbar.

Ab VIS 2.20.7 stellt der Adapter außerdem das Widget `Roborock-Steuerung` bereit. Im VIS-Editor die Webkomponente hinzufügen und die Instanz `applehome-roborock.0` (oder die verwendete Instanznummer) eintragen. Das Widget zeigt Akkustand und Betriebszustand, bietet Start, Pause/Fortsetzen und Rückkehr zur Station sowie ein Auswahlfeld für Saugen, Wischen oder Saugen und Wischen. Beim Saugen lässt sich zusätzlich die Saugstufe wählen. Karten und Räume werden in einem Popup ausgewählt; pro Auftrag sind Räume einer Karte möglich. Das Design übernimmt die verfügbare VIS-2-Farbpalette und passt Abstände und Layout an die Widget-Breite an. Der aktuelle Raum wird nur angezeigt, wenn die direkte Anmeldung eine eindeutige Live-Kartenposition liefert; sonst bleibt er unbekannt. Die angebotenen Modi sind die vom Adapter hinterlegten S7-MaxV-Modi und können je nach Gerät unterschiedlich unterstützt sein. Stations- und Fehlerhinweise erscheinen nur, wenn passende Statuswerte gemeldet werden.

Bei direkter Roborock-Anmeldung zeigt das Raumauswahl-Popup die Karte des aktuell aktiven Stockwerks. Tippe auf einen eingefärbten Raum, um ihn auszuwählen oder abzuwählen; ausgewählte Räume werden auf der Karte hervorgehoben. Die Karte wird nur für das gerade aktive Stockwerk angeboten. Für andere Stockwerke oder im Adaptermodus bleiben die verfügbaren Räume in der Liste auswählbar.

Pro Reinigung können nur Räume einer Karte ausgewählt werden. Falls erforderlich, fordert die Bridge den Roborock-Adapter auf, diese Karte zu laden, und wartet auf die Bestätigung über `deviceStatus.map_status`. Erst danach werden die Räume ausgewählt und die Segmentreinigung gestartet. Ohne Bestätigung wird kein Reinigungsbefehl gesendet.
Bei direkter Anmeldung können im VIS-Widget für ausgewählte Räume ein bis drei Reinigungsdurchgänge eingestellt werden. Die Anzahl wird zusammen mit den Raumsegmenten als `repeat` an den Roboter übermittelt; die Ausführung und die jeweilige Reinigungsrichtung steuert Roborock. Ohne Raumauswahl, im Adaptermodus und bei Starts über Apple Home ist diese Einstellung nicht verfügbar und das bisherige Verhalten bleibt unverändert. Lehnt der Roboter den Befehl ab, erscheint ein vorhandener numerischer Fehlercode im ioBroker-Protokoll.

Fordert Apple Home bei einem angedockten Roboter das Fortsetzen an, obwohl der Roboter keinen laufenden Auftrag meldet, startet die Bridge die ausgewählten Räume als neue Reinigung. Ein noch offener Raumreinigungsauftrag wird stattdessen fortgesetzt.

Nach einem erfolgreich gesendeten Start- oder Fortsetzungsbefehl zeigt Matter vorübergehend Reinigung an, solange der Roboter noch den alten Zustand meldet. Bei Bestätigung, einem Fehler, wiederholtem widersprechendem Status oder spätestens nach zwei Minuten folgt die Bridge wieder dem Roborock-Status. Die Anzeige bestätigt nicht, dass die Reinigung tatsächlich begonnen hat.

Die Räume werden in der Reihenfolge der verfügbaren Raumdaten bereitgestellt und bei mehreren bekannten Karten mit deren Namen gekennzeichnet. Eine Auswahl über mehrere Karten wird unmittelbar abgelehnt. Apple Home bestimmt die tatsächliche Darstellung und ein mögliches Stockwerk-Auswahlfeld.

Karten und Räume werden alle fünf Minuten bei ruhendem Roboter aktualisiert und an Matter weitergegeben. Bei direkter Anmeldung lädt der Adapter dazu Karten gegebenenfalls vorübergehend auf den Roboter und stellt die ursprüngliche Karte anschließend wieder her. Währenddessen werden Reinigungsstarts und Fortsetzen abgelehnt. Ist die Wiederherstellung nicht möglich, bleibt die Reinigung gesperrt, bis sie bei einem späteren Versuch gelingt; der ausstehende Kartenstand wird auch über einen Adapterneustart gespeichert. Bei einzelnen Abruffehlern bleiben bereits bekannte Räume erhalten. Nach einem Neustart werden die Raumzuordnungen erneut eingelesen; ein dauerhafter Raum-Cache besteht noch nicht. Apple Home kann Änderungen zeitverzögert anzeigen.

Wenn die Raumliste leer bleibt, zeigt das ioBroker-Protokoll Fehler beim Raumabruf und bei direkter Anmeldung die Anzahl geladener Räume und Karten. Bei einem Fehler einer einzelnen Karte werden die erfolgreich gelesenen Karten trotzdem bereitgestellt, sofern der ursprüngliche Kartenstand sicher wiederhergestellt werden konnte.
Bei einem Zeitlimit einer bestätigten Roborock-Abfrage nennt das Protokoll zusätzlich die währenddessen eingegangenen MQTT-Nachrichten und die für das Gerät lesbaren Nachrichten; deren Inhalte werden dabei nicht protokolliert.
Bleiben bei direkter Anmeldung mehrere Statusantworten aus, verbindet sich der Adapter automatisch erneut mit MQTT. Auch ein offline befindlicher Roboter kann diese Wiederverbindung auslösen.

Die Roborock-Betriebszustände werden entsprechend der Standardzuordnung des Referenzprojekts nach Matter übersetzt. Für einige Tätigkeiten ohne eigenen Matter-Zustand bleibt der letzte bekannte Zustand bestehen; bei anderen unbekannten Zuständen entscheidet `charge_status` zwischen Laden und gestoppt. Auch Zustand 1 (Start) nutzt diesen Rückfall. Rückfahrt und Stationsarbeiten behalten den vorherigen Reinigungs- und Run-Modus. Bei Ladezuständen entscheidet der Akkustand über „angedockt“ statt „ladend“; die Schwelle ist unter `Battery percentage considered fully charged` einstellbar und beträgt standardmäßig 100 %. Der separate Akku-Ladestatus berücksichtigt weiterhin `charge_status` und kann daher abweichen.

Bekannte V1-Roboterfehler und Tankwarnungen werden wie im Referenzprojekt auf Matter-Fehler abgebildet. Tankwarnungen werden bei ausdrücklich gewähltem reinem Saugen und Fehler während eines laufenden Auftrags unterdrückt; unbekannte Fehlercodes überschreiben keinen bestehenden Fehler. Im Tab `Matter` lassen sich erweiterte Betriebszustände, Lade-/Dockzustände, Roboterfehler und das Matter-Fehlerattribut unabhängig abschalten. Das Abschalten der Roboterfehler unterdrückt Tankwarnungen nicht; dafür muss das Fehlerattribut abgeschaltet werden. Für den S7 MaxV stehen die Reinigungsmodi Vacuum, Mop, Vacuum + Mop, Quiet, Balanced, Turbo und Max zur Verfügung; die geräteabhängige Auswahl unterstützter Modi aus dem Referenzprojekt ist noch nicht verfügbar.

### Hinweise

- Der neue, eigenständige Adapter kopiert nicht das Homebridge-Plugin und ist derzeit auf die Roborock-V1-Zustände und -Befehle des S7 MaxV (`roborock.vacuum.a27`) ausgelegt.
- Die Roborock-Befehle und die Matter-Einrichtung wurden mit einem echten S7 MaxV Ultra überprüft, einschließlich Fortsetzen und Kartenwechsel.
- matter.js ist eine Implementierungsbibliothek und keine Matter-Zertifizierung. Die Bridge verwendet derzeit eine Entwicklungs-Vendor-ID; für ein zertifiziertes kommerzielles Produkt sind eine produktive Vendor-ID und eine CSA-Zertifizierung erforderlich.
- Falls keine Räume oder Karten angezeigt werden, den Roboter im Ruhezustand lassen und das Adapterprotokoll sowie im Adapter-Modus die Karten in `ioBroker.roborock` prüfen.

## English

An independent Matter bridge that publishes a Roborock robot vacuum as Apple's native robotic-vacuum tile. It uses `ioBroker.roborock` for account access, status updates and commands; `ioBroker.matter` is not required.

### Requirements and installation

- Node.js 22.19.0 or later on the ioBroker host.
- For direct login: a Roborock account. Alternatively: an installed `ioBroker.roborock` adapter connected to the account.

Install on the specified ioBroker host:

```sh
iobroker url https://github.com/maximilianlais/applehome-roborock applehome-roborock --host raspberrypi --debug
```

Replace `raspberrypi` with your host name if needed. The explicit adapter name `applehome-roborock` ensures that ioBroker looks for the npm package `iobroker.applehome-roborock` in its installation directory, `node_modules/iobroker.applehome-roborock`. Review npm's install-script warnings separately; error 25 alone does not establish that they caused the failure.

If no instance exists after installation, add one in the ioBroker Admin interface.

### Setup

For direct Roborock authentication, set `Roborock authentication` to `Direct Roborock login (email/password)` and enter the account email, password and region. Use `Test Roborock login` to verify the credentials. If Roborock requires two-step verification, enter the six-digit code sent by email in the temporary code field and test the login again. The device list then loads into `Roborock device`, where you can select the DUID. The successful Roborock session is stored encrypted locally so the adapter can reuse it after restart; the verification code itself is not stored. Alternatively, select `Existing ioBroker.roborock adapter`; then the `Roborock adapter instance` and DUID settings are used.

1. For direct login, enter the Roborock credentials and region, test the login and enter the emailed verification code if requested. Then select the vacuum from the device list. In adapter mode, enter the Roborock instance (for example `roborock.0`) and the DUID from `Devices.<DUID>`.
2. Keep the Matter port at `5540` unless it is already used on this host. Set a fixed setup passcode and discriminator if needed to commission the device again after a restart.
3. Start the adapter and scan the QR code in the `Matter` tab with Apple Home or enter the manual setup code. The tab also shows the active Matter controller connection status.

The `Name shown in Apple Home` setting is applied as the Matter node label after an adapter restart (maximum 32 UTF-8 bytes). If left blank, a controller's stored label is not overwritten. Apple Home may retain its own display name; change it in Apple Home if necessary.

The Matter software version follows the adapter version; its display depends on the controller.

The battery mapping treats Roborock state 100 as fully charged, as in the reference project. When the battery percentage is missing, the battery state is unknown; while charging, the remaining time is estimated at three minutes per percentage point.

For diagnostics, enable `Enable debug logging` on the `Debug` settings page, save and restart the adapter. Messages have the prefix `[Diagnostics]` and use the `info` level; the instance log level and log filter must include `info`. The log includes changed Roborock status fields, Matter states including battery and charge state, and command translations. Sensitive fields are redacted and large values are truncated; check logs for personal information before sharing.

The bridge publishes one Matter `RoboticVacuumCleaner` endpoint with run and operational state, start/stop, pause/resume, return-to-dock, cleaning modes and battery status. When the Roborock adapter has created room states, maps and rooms can also be selected. The room list is built from `Devices.<DUID>.floors.<mapId>.<segmentId>` boolean states.

With direct login, click `Refresh map` in the `Map` tab to fetch the current Roborock V1 map, mirrored vertically; a red dot marks the robot. Use the same button to refresh it. The map view requires ioBroker Admin 8.3.27 or newer. Map images contain private floor-plan data and are not stored persistently.

When the robot answers `retry`, the bridge retries the map request up to twice. If it continues, check the robot's network connection and try again later.

During cleaning, the bridge periodically fetches the map directly from the robot. When the position is unambiguously inside a known segment of the active map, the bridge publishes it as the current Matter area and marks selected rooms as operating. Leaving a room alone does not mark it completed. If the position is unavailable, ambiguous or stale, the current area is unknown. Live maps require direct login and a V1 map response; adapter mode is not supported.

Starting with VIS 2.20.7, the adapter also provides the `Roborock control` widget. Add the web component in the VIS editor and enter the instance, for example `applehome-roborock.0`. It displays battery and operating state, offers start, pause/resume and return-to-dock actions, and provides a cleaning-type selector for vacuum, mop, or vacuum and mop. Suction power can also be selected when vacuuming. Choose maps and rooms in a popup; each job can include rooms from one map. Its colors follow the available VIS 2 palette, and spacing and layout adapt to the widget width. The current room is shown only when direct login provides an unambiguous live-map position; otherwise it remains unknown. The listed modes are the adapter's configured S7 MaxV modes and may not all be supported by every device. Dock and error alerts are shown only when corresponding status values are reported.

With direct Roborock login, the room-selection popup displays the currently active floor map. Tap a colored room to select or deselect it; selected rooms are highlighted on the map. Only the currently active floor can be shown. Rooms on other floors and rooms in adapter mode remain available in the list.

Room cleaning is limited to one map per run. When needed, the bridge asks the Roborock adapter to load that map and waits for `deviceStatus.map_status` to confirm it before selecting the requested rooms and starting segment cleaning. If the switch is not confirmed, no cleaning command is sent.
With direct login, the VIS widget can request one to three cleaning passes for selected rooms. The count is sent with the room segments as `repeat`; Roborock controls how the passes and their directions are executed. Without selected rooms, in adapter mode, and for starts from Apple Home, this setting is unavailable and existing behavior remains unchanged. If the robot rejects the command, a numeric error code is logged when available.

If Apple Home requests resume while the robot is docked and reports no active task, the bridge starts a new clean of the selected rooms. An unfinished room-cleaning task is resumed instead.

After a start or resume command is sent successfully, Matter temporarily displays cleaning while the robot still reports its previous state. The bridge returns to the Roborock status on confirmation, an error, repeated contradictory updates, or after at most two minutes. This display does not confirm that cleaning has actually started.

Rooms are published in the order of the available room data and labelled with their map name when multiple maps are known. A selection spanning multiple maps is rejected immediately. Apple Home controls the display and any floor selector.

Maps and rooms are refreshed every five minutes while the robot is idle and published to Matter. With direct login the adapter may temporarily load maps on the robot and then restores the original map. Cleaning starts and resumes are rejected during this process. If restoration fails, cleaning remains blocked until a later retry succeeds; the pending original map is also stored across adapter restarts. Previously known rooms are retained when individual requests fail. Room mappings are fetched again after restart; there is no persistent room cache yet. Apple Home may display changes with a delay.

If the room list remains empty, the ioBroker log reports room-fetch errors and, with direct login, how many rooms and maps were loaded. If one map fails, successfully loaded maps are still published provided the original map was safely restored.
When a confirmed Roborock request times out, the log also reports the MQTT messages received while waiting and those decoded for the device; their contents are not logged.
With direct login, the adapter reconnects to MQTT automatically if several status responses are missed. An offline robot can also trigger this reconnection.

Roborock operational states follow the reference project's default Matter mapping. Activities without a matching Matter state retain the last known state; for other unknown states, `charge_status` selects charging or stopped. State 1 (starting) also uses this fallback. Return trips and dock activities retain the previous clean and run modes. For charging states, the battery level selects docked at the configurable `Battery percentage considered fully charged` threshold (100% by default). The separate battery charge attribute still uses `charge_status` and can therefore differ.

Known V1 robot errors and tank warnings are mapped to Matter errors as in the reference project. Tank warnings are suppressed for an explicitly selected vacuum-only mode, and errors are suppressed during an active run; unknown error codes do not overwrite an existing error. The `Matter` tab independently controls extended states, charging/docked states, robot errors and the Matter error attribute. Disabling robot errors does not disable tank warnings; disable the error attribute for that. S7 MaxV cleaning modes are exposed as Vacuum, Mop, Vacuum + Mop, Quiet, Balanced, Turbo and Max; the reference project's device-dependent mode selection is not yet available.

### Notes

- This new standalone adapter does not copy the Homebridge plugin and currently targets the Roborock V1 state and command layout used by the S7 MaxV (`roborock.vacuum.a27`).
- Roborock commands and Matter commissioning have been verified with a physical S7 MaxV Ultra, including resume and map switching.
- matter.js is an implementation library, not a Matter certification. The bridge currently uses the development vendor ID; a production vendor ID and CSA certification are required for a certified commercial product.
- If no rooms or maps are shown, leave the robot idle and check the adapter log and, in adapter mode, the maps in `ioBroker.roborock`.

## Entwicklung / Development

```sh
npm install
npm test
```
