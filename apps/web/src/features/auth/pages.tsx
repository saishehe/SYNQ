import { type Me } from '@atmos/contracts';
import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { workspacesFor } from '../../app/workspaces.ts';
import { Button, Field, Form } from '../../design/Form.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { request } from '../../lib/api.ts';
import { install, isApple, usePwa } from '../../lib/pwa.ts';
import { useAuth } from './useAuth.ts';

/** `state` is set only by RequireAccess, for a scanned payment code or an invitation link. */
const landing = (me: Me, state: unknown) => (me.mustChangePassword ? '/profile'
  : ((me.role === 'student' || me.role === 'guest') && (state as { from?: string } | null)?.from) || workspacesFor(me)[0]?.home || '/profile');

export function LoginPage() {
  const { me, signIn } = useAuth();
  const { state } = useLocation();
  if (me) return <Navigate to={landing(me, state)} replace />;
  return (
    <Page title="Sign in" intro={/^\/(invite|join)\//.test((state as { from?: string } | null)?.from ?? '') ? 'Sign in to open your invitation. New here? Create an External guest account, with the email address you were invited at.' : undefined}>
      <Form submit="Sign in" onSubmit={(v) => signIn('/auth/login', v)}>
        <Field label="Email" name="email" type="email" autoComplete="username" />
        <Field label="Password" name="password" type="password" autoComplete="current-password" />
      </Form>
      <p className="text-sm text-muted">New here? <Link to="/register" state={state} className="border-b border-ember text-ink">Create an account</Link></p>
    </Page>
  );
}

export function RegisterPage() {
  const { me, signIn } = useAuth();
  const { state } = useLocation();
  const [kind, setKind] = useState<'student' | 'guest'>(/^\/(invite|join)\//.test((state as { from?: string } | null)?.from ?? '') ? 'guest' : 'student');
  if (me) return <Navigate to={landing(me, state)} replace />;
  return (
    <Page title="Create an account" intro="Vendor, guard and staff accounts are set up by the organisers.">
      <fieldset className="flex gap-6 text-sm">
        <legend className="sr-only">I am a</legend>
        {(['student', 'guest'] as const).map((value) => (
          <label key={value} className="flex min-h-9 items-center gap-2">
            <input type="radio" checked={kind === value} onChange={() => setKind(value)} />
            {value === 'student' ? 'BITS Hyderabad student' : 'External guest'}
          </label>
        ))}
      </fieldset>
      <Form key={kind} submit="Create account" onSubmit={(v) => signIn(`/auth/register/${kind}`, v)}>
        <Field label="Full name" name="fullName" autoComplete="name" />
        <Field label={kind === 'student' ? 'College email' : 'Email'} name="email" type="email" autoComplete="email" />
        {kind === 'student'
          ? <Field label="Student ID" name="studentId" />
          : <Field label="College or organisation (optional)" name="organisation" autoComplete="organization" />}
        <Field label="Phone (optional)" name="phone" type="tel" autoComplete="tel" />
        <Field label="Password" name="password" type="password" autoComplete="new-password" hint="At least 10 characters" />
      </Form>
    </Page>
  );
}

export function ProfilePage() {
  const { me, reload } = useAuth();
  const navigate = useNavigate();
  const [saved, setSaved] = useState('');
  if (!me) return null;
  return (
    <Page title="Profile" intro={<>{me.email}{me.studentId && `, ID ${me.studentId}`}</>}>
      {me.mustChangePassword && <p role="alert" className="text-warn">Replace your temporary password to continue.</p>}
      {saved && <p role="status" className="text-good">{saved}</p>}
      {!me.mustChangePassword && (
        <InstallApp />
      )}
      {!me.mustChangePassword && (
        <Block title="Details">
          <Form submit="Save details" onSubmit={async (_v, data) => {
            await request('PATCH', '/me', { fullName: data.get('fullName'), phone: data.get('phone') });
            await reload();
            setSaved('Details saved');
          }}>
            <Field label="Full name" name="fullName" defaultValue={me.fullName} autoComplete="name" />
            <Field label="Phone" name="phone" type="tel" defaultValue={me.phone ?? ''} autoComplete="tel" />
          </Form>
        </Block>
      )}
      <Block title="Password">
        <Form submit="Change password" reset onSubmit={async (v) => {
          await request('POST', '/me/password', v);
          const first = me.mustChangePassword;
          await reload();
          setSaved('Password changed. Other devices have been signed out');
          if (first) await navigate('/login');
        }}>
          <Field label="Current password" name="currentPassword" type="password" autoComplete="current-password" />
          <Field label="New password" name="newPassword" type="password" autoComplete="new-password" hint="At least 10 characters" />
        </Form>
      </Block>
    </Page>
  );
}

function InstallApp() {
  const pwa = usePwa();
  return (
    <Block title="ATMOS on this device">
      {pwa.installed ? <p className="text-sm text-muted">Installed.</p>
        : pwa.install ? <Button tone="main" className="min-h-11" onClick={() => void install()}>Install ATMOS</Button>
          : <p className="max-w-2xl text-sm text-muted">{isApple()
            ? 'In Safari, tap Share, then Add to Home Screen. Sign in once inside the installed app.'
            : 'If your browser can install ATMOS, its menu shows "Install app" or "Add to Home screen".'}</p>}
    </Block>
  );
}
