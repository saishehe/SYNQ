import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Problem } from '../../design/Notice.tsx';
import { Page } from '../../design/Page.tsx';
import { QrReader } from '../../design/QrReader.tsx';
import { useOnline } from '../../lib/online.ts';
import { payPath } from '../../lib/payCode.ts';
import { OFFLINE } from './shared.tsx';

export function ScanPage() {
  const online = useOnline();
  const navigate = useNavigate();
  const [problem, setProblem] = useState('');
  const follow = (text: string) => {
    const path = payPath(text);
    if (path) void navigate(path);
    else setProblem('That is not an ATMOS payment code. Scan the code shown by the stall.');
  };
  return (
    <Page title="Pay a stall" intro="Scan the code at the stall. You see the stall, the items and the exact amount before anything is charged.">
      <Problem message={online ? problem : OFFLINE} />
      <QrReader onText={follow} onStart={() => setProblem('')} disabled={!online} />
      <p className="text-sm text-muted">Stalls never scan you: only you can approve a payment. <Link to="/wallet" className="underline underline-offset-4">Open my wallet</Link></p>
    </Page>
  );
}
