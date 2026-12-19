import React from 'react';
import { fmtDateTime, latestPullFailure, type RecoLogEntry } from '@/lib/recoSources';

interface Props {
  log: RecoLogEntry[];
  names: Map<string, string>;
}

// Extension 0.21.8: the last Pull that saved nothing says why, under "Not
// pulled", with what the portal page showed (reco_pull_failed).
const RecoPullFailedNote: React.FC<Props> = ({ log, names }) => {
  const f = latestPullFailure(log);
  if (!f) return null;
  const who = f.actor_id ? names.get(f.actor_id) : null;
  return (
    <div className="mt-1 rounded border border-destructive/30 bg-destructive/5 px-2 py-1 text-[11px] font-normal text-destructive">
      <p>
        <span className="font-semibold">Last Pull saved nothing</span> ({fmtDateTime(f.logged_at)}{who ? `, ${who}` : ''}): {f.reason}
      </p>
      {f.after?.page && <p className="mt-0.5 text-muted-foreground">The portal page said: “{f.after.page}”</p>}
    </div>
  );
};

export default RecoPullFailedNote;
