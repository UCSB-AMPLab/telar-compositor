/**
 * This module deals with the build phases the Publish page receives while it
 * polls a site's build on GitHub Actions.
 *
 * The page draws its publishing tracker from these phases, and when a build
 * fails, the failure card names the phase that failed. A poll that already
 * knows the run reads that run's steps, and a GitHub error fails the poll. A
 * poll that does not know the run yet reads the steps only once the run has
 * completed: the page stops polling when it sees a finished run, so a build
 * that fails before the first poll would otherwise reach the card with no
 * phases. A GitHub error on that read leaves the phases unknown, and the card
 * falls back to its general message.
 *
 * @version v1.5.7-beta
 */
import {
  getJobSteps,
  mapStepsToBuildPhases,
  type BuildPhaseStatus,
  type WorkflowRun,
} from "~/lib/commit.server";

export async function pollBuildPhases(
  token: string,
  owner: string,
  repo: string,
  run: WorkflowRun,
  runIdParam: string | null,
): Promise<BuildPhaseStatus[] | null> {
  if (runIdParam) {
    return mapStepsToBuildPhases(await getJobSteps(token, owner, repo, Number(runIdParam)));
  }
  if (run.status !== "completed") return null;
  try {
    return mapStepsToBuildPhases(await getJobSteps(token, owner, repo, run.id));
  } catch (err) {
    console.error("[publish] poll-build phases unavailable", err);
    return null;
  }
}
