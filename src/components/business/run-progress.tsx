"use client";

import { useEffect, useState } from "react";
import { CircleCheck, Circle, CircleX, Loader2 } from "lucide-react";
import { stepLabel } from "@/modules/business/steps";

export interface RunStep { stepKey: string; status: "PENDING" | "RUNNING" | "OK" | "FAILED"; message: string | null }
export interface Run {
    id: string;
    kind: string;
    status: "PENDING" | "RUNNING" | "OK" | "FAILED";
    startedAt: string;
    finishedAt: string | null;
    businessId: string | null;
    steps: RunStep[];
    tenant?: { id: string; slug: string; name: string; status: string; lastError: string | null };
}

/** Polls GET /api/business/runs/{runId} until the run finishes. */
export function useRun(runId: string | null, onDone?: (run: Run) => void) {
    const [run, setRun] = useState<Run | null>(null);
    useEffect(() => {
        if (!runId) return;
        let stop = false;
        let timer: ReturnType<typeof setTimeout>;
        const tick = async () => {
            try {
                const res = await fetch(`/api/business/runs/${runId}`, { cache: "no-store" });
                const json = await res.json();
                if (stop) return;
                if (json.status) {
                    setRun(json.data);
                    if (json.data.status === "OK" || json.data.status === "FAILED") {
                        onDone?.(json.data);
                        return;
                    }
                }
            } catch {
                /* keep polling */
            }
            if (!stop) timer = setTimeout(tick, 1000);
        };
        tick();
        return () => {
            stop = true;
            clearTimeout(timer);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- onDone only matters at the end of the run
    }, [runId]);
    return run;
}

export function StepList({ steps }: { steps: RunStep[] }) {
    return (
        <ol className="space-y-2.5">
            {steps.map((s) => (
                <li key={s.stepKey} className="flex gap-2 text-sm">
                    <span className="mt-0.5 shrink-0">
                        {s.status === "OK" ? <CircleCheck className="h-4 w-4 text-green-600" />
                            : s.status === "RUNNING" ? <Loader2 className="h-4 w-4 animate-spin text-primary" />
                                : s.status === "FAILED" ? <CircleX className="h-4 w-4 text-destructive" />
                                    : <Circle className="h-4 w-4 text-muted-foreground" />}
                    </span>
                    <span className="min-w-0">
                        <span className={s.status === "PENDING" ? "text-muted-foreground" : ""}>{stepLabel(s.stepKey)}</span>
                        {s.message && (
                            <span className={`block text-xs break-words ${s.status === "FAILED" ? "text-destructive" : "text-muted-foreground"}`}>
                                {s.message}
                            </span>
                        )}
                    </span>
                </li>
            ))}
        </ol>
    );
}
