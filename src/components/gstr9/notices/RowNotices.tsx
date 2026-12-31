import React from 'react';
import { rowMessages, type RowMessage } from '@/lib/gstr9/rightRows';
import { useWorkspace } from '../WorkspaceContext';
import { StepNotice } from './StepNotices';

/** Amounts moved to, or waiting for, the right row of GSTR-9 (§77, rightRows.ts), as chips on the step that holds them. */
const RowNotices: React.FC<{ step: RowMessage['step'] }> = ({ step }) => {
  const { workings } = useWorkspace();
  return (
    <>
      {rowMessages(workings.itc.rows).filter((m) => m.step === step).map((m) => (
        <StepNotice key={m.id} id={m.id} level={m.level} short={m.short}>{m.text}</StepNotice>
      ))}
    </>
  );
};

export default RowNotices;
