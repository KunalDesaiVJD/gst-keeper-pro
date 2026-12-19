// v3 (19 Dec 2026): a page's problems as one red banner (the board's `.ban er`)
// in place of the red ProblemLine; each problem stays a link to where it is
// fixed, and a normal day shows nothing.
import React from 'react';
import { Link } from 'react-router-dom';
import { InfoBanner } from '@/components/page';
import type { Problem } from '@/components/notices/ui/ProblemLine';

export const ProblemBanner: React.FC<{ problems: (Problem | null | false | undefined)[]; tone?: 'error' | 'warn' }> = ({ problems, tone = 'error' }) => {
  const list = problems.filter((p): p is Problem => !!p);
  if (!list.length) return null;
  const [first, ...rest] = list;
  return (
    <InfoBanner
      tone={tone}
      lead={first.to ? <Link to={first.to} className="underline-offset-2 hover:underline">{first.text}.</Link> : `${first.text}.`}
    >
      {rest.map((p, i) => (
        <React.Fragment key={p.key}>
          {i > 0 && ' · '}
          {p.to ? <Link to={p.to} className="underline underline-offset-2">{p.text}</Link> : p.text}
        </React.Fragment>
      ))}
    </InfoBanner>
  );
};

export default ProblemBanner;
