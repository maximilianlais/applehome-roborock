import { AsyncObservable } from "@matter/main";
import {
    OperationalStateUtils,
    RvcOperationalStateServer,
    RvcRunModeServer,
    RvcCleanModeServer,
} from "@matter/main/behaviors";
import { ModeBase, OperationalState, RvcOperationalState, RvcRunMode, RvcCleanMode } from "@matter/main/clusters";

const CompletingOperationalStateServer = RvcOperationalStateServer.enable({
    events: { operationCompletion: true },
});

export class RoborockOperationalStateServer extends CompletingOperationalStateServer {
    static Events = class extends CompletingOperationalStateServer.Events {
        pauseTriggered = AsyncObservable();
        resumeTriggered = AsyncObservable();
        goHomeTriggered = AsyncObservable();
    };

    initialize() {
        const result = super.initialize();
        this.reactTo(this.events.operationalState$Changed, (state, previousState) => {
            const wasOperating =
                previousState === RvcOperationalState.OperationalState.Running ||
                previousState === RvcOperationalState.OperationalState.Paused;
            const isOperating =
                state === RvcOperationalState.OperationalState.Running ||
                state === RvcOperationalState.OperationalState.Paused;
            if (wasOperating && !isOperating) {
                const completionErrorCode =
                    state === RvcOperationalState.OperationalState.Error
                        ? this.state.operationalError.errorStateId
                        : OperationalState.ErrorState.NoError;
                return this.events.operationCompletion.emit({ completionErrorCode }, this.context);
            }
        });
        return result;
    }

    async pause() {
        const result = OperationalStateUtils.assertRvcPause(this.state.operationalState);
        if (result.commandResponseState.errorStateId === OperationalState.ErrorState.NoError) {
            await this.events.pauseTriggered.emit();
        }
        return result;
    }

    async resume() {
        const result = OperationalStateUtils.assertRvcResume(this.state.operationalState);
        if (result.commandResponseState.errorStateId === OperationalState.ErrorState.NoError) {
            await this.events.resumeTriggered.emit();
        }
        return result;
    }

    async goHome() {
        const result = OperationalStateUtils.assertRvcGoHome(this.state.operationalState);
        if (result.commandResponseState.errorStateId === OperationalState.ErrorState.NoError) {
            await this.events.goHomeTriggered.emit();
        }
        return result;
    }
}

export class RoborockRunModeServer extends RvcRunModeServer.with(RvcRunMode.Feature.DirectModeChange) {
    static Events = class extends RvcRunModeServer.Events {
        modeSelected = AsyncObservable();
    };

    async changeToMode(request) {
        const result = await super.changeToMode(request);
        if (result.status === ModeBase.ModeChangeStatus.Success) {
            await this.events.modeSelected.emit(request.newMode);
        }
        return result;
    }
}

export class RoborockCleanModeServer extends RvcCleanModeServer.with(RvcCleanMode.Feature.DirectModeChange) {
    static Events = class extends RvcCleanModeServer.Events {
        modeSelected = AsyncObservable();
    };

    async changeToMode(request) {
        const result = await super.changeToMode(request);
        if (result.status === ModeBase.ModeChangeStatus.Success) {
            await this.events.modeSelected.emit(request.newMode);
        }
        return result;
    }
}
