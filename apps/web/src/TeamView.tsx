import { type MerchantAccess, teamPageSchema } from "@fcom/contracts";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Invitations } from "./Invitations.tsx";

function focusConfirmation(button: HTMLButtonElement | null) {
  button?.focus();
}

export function TeamView({ merchant }: { merchant: MerchantAccess }) {
  const client = useQueryClient();
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const restoreFocusId = useRef<string | null>(null);
  const queryKey = ["merchant", merchant.id, "team"];
  const team = useInfiniteQuery({
    queryKey,
    initialPageParam: "",
    queryFn: async ({ signal, pageParam }) => {
      try {
        const response = await fetch(
          `/api/merchants/${merchant.id}/team${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ""}`,
          { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) },
        );
        if (!response.ok) throw new Error("Team unavailable");
        return teamPageSchema.parse(await response.json());
      } catch (cause) {
        if (signal.aborted) throw cause;
        throw new Error("Your team couldn’t load. Try again or refresh your session.");
      }
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
    refetchInterval: 30000,
  });
  const remove = useMutation({
    mutationFn: async (userId: string) => {
      let response: Response;
      try {
        response = await fetch(`/api/merchants/${merchant.id}/team/${encodeURIComponent(userId)}`, {
          method: "DELETE",
          signal: AbortSignal.timeout(10000),
        });
      } catch {
        throw new Error(
          "The removal couldn’t be confirmed. Retry to check and finish removing access.",
        );
      }
      if (response.status === 409) throw new Error("Owner access cannot be removed here.");
      if (!response.ok)
        throw new Error("Access couldn’t be removed. Refresh the team and try again.");
    },
    onSuccess: async () => {
      setConfirmId(null);
      await client.invalidateQueries({ queryKey });
    },
  });
  const members = [
    ...new Map(
      team.data?.pages.flatMap((page) => page.items).map((member) => [member.userId, member]),
    ).values(),
  ];
  const readFailed = team.isError || team.isFetchNextPageError;
  return (
    <section className="team-panel" aria-labelledby="team-title">
      <h1 id="team-title">Team</h1>
      <p className="team-description">
        Manage who can access {merchant.name}. Invite staff with a one-time token, or ask your
        operator to provision an account. Email verification and password recovery are not
        available.
      </p>
      <p className="team-description">
        Removing access keeps conversation history. An owner can take over their assigned
        conversations.
      </p>
      <Invitations merchant={merchant} />
      {team.isPending ? <p role="status">Loading your team…</p> : null}
      {readFailed ? (
        <div className="team-feedback">
          <p role="alert">{team.error?.message ?? "The next team members couldn’t load."}</p>
          <button
            type="button"
            disabled={team.isFetching}
            onClick={() => void (team.isFetchNextPageError ? team.fetchNextPage() : team.refetch())}
          >
            {team.isFetching ? "Refreshing…" : "Try again"}
          </button>
        </div>
      ) : null}
      {remove.isError ? <p role="alert">{remove.error.message}</p> : null}
      {remove.isSuccess && !remove.isPending && !readFailed ? (
        <p role="status">Staff access removed.</p>
      ) : null}
      {!team.isPending && !readFailed && members.length === 0 ? (
        <p>No team members to show. Refresh your session to check access.</p>
      ) : null}
      {members.length > 0 ? (
        <ul className="team-list">
          {members.map((member) => (
            <li key={member.userId} className="team-member">
              <div className="team-person">
                <strong>{member.name}</strong>
                <span>{member.role === "owner" ? "Owner · protected" : "Staff"}</span>
              </div>
              {member.role === "staff" ? (
                confirmId === member.userId ? (
                  <div className="team-confirm">
                    <p id="team-remove-help">Remove {member.name}’s access to this merchant?</p>
                    <div className="team-actions">
                      <button
                        className="team-remove"
                        ref={focusConfirmation}
                        type="button"
                        aria-describedby="team-remove-help"
                        disabled={remove.isPending || readFailed}
                        onClick={() => remove.mutate(member.userId)}
                      >
                        {remove.isPending ? "Removing…" : "Confirm removal"}
                      </button>
                      <button
                        type="button"
                        disabled={remove.isPending}
                        onClick={() => {
                          restoreFocusId.current = member.userId;
                          setConfirmId(null);
                          remove.reset();
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={remove.isPending || readFailed}
                    aria-label={`Remove access for ${member.name}`}
                    ref={(button) => {
                      if (button && restoreFocusId.current === member.userId) {
                        button.focus();
                        restoreFocusId.current = null;
                      }
                    }}
                    onClick={() => {
                      remove.reset();
                      setConfirmId(member.userId);
                    }}
                  >
                    Remove access
                  </button>
                )
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {team.hasNextPage ? (
        <button
          type="button"
          disabled={team.isFetching || remove.isPending || readFailed}
          onClick={() => void team.fetchNextPage()}
        >
          {team.isFetchingNextPage ? "Loading more…" : "Load more members"}
        </button>
      ) : null}
    </section>
  );
}
