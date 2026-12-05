import { Badge } from "@/components/ui/badge";

const STYLES: Record<string, string> = {
    ACTIVE: "bg-green-500/15 text-green-700 dark:text-green-400 border-green-500/30",
    OK: "bg-green-500/15 text-green-700 dark:text-green-400 border-green-500/30",
    PROVISIONING: "bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/30",
    RUNNING: "bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/30",
    PAUSED: "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30",
    FAILED: "bg-red-500/15 text-red-700 dark:text-red-400 border-red-500/30",
};

export function StatusBadge({ status }: { status: string }) {
    return (
        <Badge variant="outline" className={STYLES[status] ?? ""}>
            {status.charAt(0) + status.slice(1).toLowerCase()}
        </Badge>
    );
}
