# ioBroker Apple Home Roborock

An independent Matter bridge that publishes a Roborock robot vacuum as Apple's native robotic-vacuum tile. It uses the existing `ioBroker.roborock` adapter for Roborock account access, status updates and commands; it does not depend on `ioBroker.matter`.

## Setup

1. Install this adapter in ioBroker and make sure `ioBroker.roborock` is connected to your Roborock account.
2. In this adapter's settings, enter the Roborock adapter instance (for example `roborock.0`) and the vacuum's DUID from `Devices.<DUID>`.
3. Keep the Matter port at `5540` unless another Matter device on this host already uses it. Set a fixed setup passcode and discriminator if you need to commission the device again after a restart.
4. Start the adapter and add the Matter accessory in Apple Home using the setup code announced by matter.js.

The bridge publishes one Matter `RoboticVacuumCleaner` endpoint with run and operational state, start/stop, pause/resume, return-to-dock, cleaning modes, battery status, and (when the Roborock adapter has created floor room states) selectable maps and rooms. The room list is built from `Devices.<DUID>.floors.<mapId>.<segmentId>` boolean states.

Room cleaning is limited to one map per run. When needed, the bridge asks the Roborock adapter to load that map, waits for `deviceStatus.map_status` to confirm it, selects the requested room states and starts segment cleaning. If a map switch is not confirmed, the cleaning command is not sent.

Status/error codes are translated to Matter states; unknown Roborock states are reported as stopped rather than guessed. S7 MaxV family clean modes are exposed as Vacuum, Mop, Vacuum + Mop, Quiet, Balanced, Turbo, Max and Max+.

## Notes

- This is a new, standalone adapter. It does not copy the Homebridge plugin and currently targets the Roborock V1 state/command layout used by the S7 MaxV (`roborock.vacuum.a27`).
- Roborock adapter commands and Matter commissioning have not yet been verified against a physical S7 MaxV Ultra. In particular, resume and map-switch behavior should be confirmed on-device.
- matter.js is an implementation library, not a Matter certification. The bridge currently uses the development vendor ID; a production vendor ID and CSA certification are required for a certified commercial product.
- If no room/floor states exist yet, refresh the robot's maps in `ioBroker.roborock` and restart this bridge to discover them.

## Development

```sh
npm install
npm test
```
