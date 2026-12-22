import { runOfflineEvaluation } from "@fcom/agent/evaluation";

const report = await runOfflineEvaluation();
console.log(JSON.stringify(report, null, 2));
if (report.workflow.status !== "passed") process.exitCode = 1;
