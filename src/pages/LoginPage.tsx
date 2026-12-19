import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { useNavigate } from 'react-router-dom';
import { useAuth, type LoginResult } from '@/contexts/AuthContext';
import { Checkbox } from '@/components/ui/checkbox';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/components/ui/input-otp';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AlertTriangle, ArrowLeft, Lock, ShieldAlert, ShieldCheck, Smartphone, User } from 'lucide-react';
import { toast } from 'sonner';
import { AFTER_LOGIN_KEY } from '@/lib/docLinks';
import { FirmLogo } from '@/components/brand/FirmLogo';
import { useFirmBrand } from '@/lib/firmBrandLoad';
import ChangePasswordDialog from '@/components/auth/ChangePasswordDialog';
import ForgotPasswordDialog from '@/components/auth/ForgotPasswordDialog';
import ClientForgotPasswordDialog from '@/components/auth/ClientForgotPasswordDialog';
import { detectDeviceClass } from '@/lib/device';

const LoginPage: React.FC = () => {
  const brand = useFirmBrand();
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [showFirstLoginDialog, setShowFirstLoginDialog] = useState(false);
  const [pendingUserName, setPendingUserName] = useState('');
  
  // After the password: the authenticator code ('totp'), or its first set-up ('enroll').
  const [codeStep, setCodeStep] = useState<{ kind: 'totp' | 'enroll'; challenge: string; secret?: string; otpauthUri?: string; canTrust?: boolean } | null>(null);
  // "Trust this device" (the days are a policy, trusted_device_days; 30 by default): no code on this device until then (never offered to the seller's login).
  // On a phone it starts unticked (PWA, 19 Dec 2026): phones are lost and lent.
  const [trustDevice, setTrustDevice] = useState(() => detectDeviceClass() !== 'phone');
  const [code, setCode] = useState('');
  const [qr, setQr] = useState<string | null>(null);
  // Signed in from more than 3 IP addresses this financial year: said before going on.
  const [ipWarning, setIpWarning] = useState<{ count: number; ips: string[] } | null>(null);

  const { login, verifyLoginCode, completeFirstLogin } = useAuth();
  const onPhone = detectDeviceClass() === 'phone';
  const navigate = useNavigate();

  useEffect(() => {
    let live = true;
    setQr(null);
    if (codeStep?.kind === 'enroll' && codeStep.otpauthUri) {
      QRCode.toDataURL(codeStep.otpauthUri, { margin: 1, width: 200, errorCorrectionLevel: 'M' })
        .then((url) => { if (live) setQr(url); })
        .catch(() => { if (live) setQr(null); });
    }
    return () => { live = false; };
  }, [codeStep]);

  // One step's answer: the code step, the IP notice, or in.
  const afterStep = (result: LoginResult) => {
    if (!result.success) {
      if (result.restart) { setCodeStep(null); setCode(''); setPassword(''); }
      return;
    }
    if (result.isFirstLogin) {
      setPendingUserName(userId);
      setShowFirstLoginDialog(true);
      return;
    }
    if (result.step && result.challenge) {
      setCodeStep({ kind: result.step, challenge: result.challenge, secret: result.secret, otpauthUri: result.otpauthUri, canTrust: result.canTrust });
      setCode('');
      return;
    }
    if (result.ipWarning) {
      setCodeStep(null);
      setIpWarning(result.ipWarning);
      return;
    }
    navigate(afterLogin());
  };

  const submitCode = async (value: string) => {
    if (!codeStep || value.length !== 6 || isLoading) return;
    setIsLoading(true);
    try {
      const result = await verifyLoginCode(codeStep.challenge, value, !!codeStep.canTrust && trustDevice);
      if (!result.success) setCode('');
      afterStep(result);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!userId.trim() || !password.trim()) {
      toast.error('Please enter both User ID and Password.');
      return;
    }

    setIsLoading(true);
    
    try {
      afterStep(await login(userId, password));
    } finally {
      setIsLoading(false);
    }
  };

  const handleFirstLoginPasswordChange = async (newPassword: string) => {
    const result = await completeFirstLogin(newPassword);
    if (result.success) {
      setShowFirstLoginDialog(false);
      afterStep(result);
    }
  };

  // Back to the document link that sent the person here, else the dashboard.
  const afterLogin = () => {
    let next: string | null = null;
    try { next = sessionStorage.getItem(AFTER_LOGIN_KEY); sessionStorage.removeItem(AFTER_LOGIN_KEY); } catch { next = null; }
    return next && /^\/d\/[A-Za-z0-9_-]{12}(\?[^#]*)?$/.test(next) ? next : '/dashboard';
  };

  // Check if the user ID looks like a staff ID (not a PAN)
  const isStaffUser = (id: string): boolean => {
    // PAN is 10 characters with specific format: ABCDE1234F
    const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
    return !panRegex.test(id.toUpperCase());
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-primary/5 via-background to-primary/10 p-4">
      <div className="w-full max-w-md animate-fade-in">
        <Card className="shadow-xl border-0 bg-card/95 backdrop-blur-sm">
          <CardHeader className="text-center space-y-4 pb-2">
            {/* Logo */}
            <div className="flex justify-center">
              <FirmLogo className="h-16 object-contain" textClassName="text-xl" />
            </div>
            <div>
              <CardTitle className="text-2xl font-heading text-primary">
                {brand.productName}
              </CardTitle>
              <CardDescription className="text-muted-foreground mt-1">
                Sign in to access your account
              </CardDescription>
            </div>
          </CardHeader>
          
          <CardContent className="pt-4">
            {ipWarning ? (
              <div className="space-y-4">
                <div className="flex items-start gap-3 rounded-lg border border-warning/40 bg-warning/10 p-4">
                  <ShieldAlert className="h-5 w-5 text-warning shrink-0 mt-0.5" />
                  <div className="text-sm space-y-1.5">
                    <p className="font-medium text-foreground">Security notice</p>
                    <p className="text-muted-foreground">
                      This financial year your account has been signed in from {ipWarning.count} different IP addresses
                      (more than 3). The administrator has been told. If any of these was not you, change your password
                      and tell the administrator.
                    </p>
                    <p className="font-mono text-xs text-foreground break-all">{ipWarning.ips.join(', ')}</p>
                  </div>
                </div>
                <Button className="w-full h-11 font-medium" onClick={() => { setIpWarning(null); navigate(afterLogin()); }}>
                  I understand, continue
                </Button>
              </div>
            ) : codeStep ? (
              <div className="space-y-5">
                {codeStep.kind === 'enroll' ? (
                  <div className="space-y-3">
                    <div className="flex items-start gap-2 text-sm">
                      <Smartphone className="h-4 w-4 mt-0.5 text-primary shrink-0" />
                      <p className="text-muted-foreground">
                        <span className="font-medium text-foreground">Set up your authenticator app.</span>{' '}
                        Open Google Authenticator, Microsoft Authenticator or any authenticator app on your phone,
                        add an account and scan this code. Then type the 6-digit code it shows.
                      </p>
                    </div>
                    <div className="flex justify-center">
                      {qr
                        ? <img src={qr} alt="Authenticator QR code" className="h-44 w-44 rounded-md border bg-white p-1" />
                        : <div className="h-44 w-44 rounded-md border bg-muted animate-pulse" />}
                    </div>
                    {codeStep.secret && (
                      <p className="text-center text-xs text-muted-foreground">
                        Cannot scan? Enter this key by hand:<br />
                        <span className="font-mono text-sm text-foreground tracking-wider select-all break-all">
                          {codeStep.secret.replace(/(.{4})/g, '$1 ').trim()}
                        </span>
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="flex items-start gap-2 text-sm">
                    <ShieldCheck className="h-4 w-4 mt-0.5 text-primary shrink-0" />
                    <p className="text-muted-foreground">
                      Enter the 6-digit code from your authenticator app.
                    </p>
                  </div>
                )}
                {codeStep.canTrust && (
                  <label className="flex items-start gap-2 text-sm cursor-pointer select-none">
                    <Checkbox
                      checked={trustDevice}
                      onCheckedChange={(v) => setTrustDevice(v === true)}
                      disabled={isLoading}
                      className="mt-0.5"
                    />
                    <span>
                      {onPhone ? 'Trust this phone for 30 days' : 'Trust this device'}
                      <span className="block text-xs text-muted-foreground">
                        {onPhone
                          ? 'No code on this phone for the days the firm allows (30 unless changed). Your computer stays signed in.'
                          : 'No code on this computer and browser for the days the firm allows (Settings → Controls; 30 unless changed). Leave unticked on a shared or public computer.'}
                      </span>
                    </span>
                  </label>
                )}
                <div className="flex justify-center">
                  <InputOTP
                    maxLength={6}
                    value={code}
                    onChange={(v) => { setCode(v); if (v.length === 6) void submitCode(v); }}
                    autoFocus
                    inputMode="numeric"
                    pattern="^[0-9]*$"
                    disabled={isLoading}
                  >
                    <InputOTPGroup>
                      {[0, 1, 2, 3, 4, 5].map((i) => <InputOTPSlot key={i} index={i} className="h-11 w-11 text-lg" />)}
                    </InputOTPGroup>
                  </InputOTP>
                </div>
                <Button className="w-full h-11 font-medium" disabled={isLoading || code.length !== 6} onClick={() => void submitCode(code)}>
                  {isLoading ? 'Checking...' : codeStep.kind === 'enroll' ? 'Finish set-up and sign in' : 'Verify and sign in'}
                </Button>
                <button
                  type="button"
                  className="w-full text-xs text-muted-foreground hover:text-foreground flex items-center justify-center gap-1"
                  onClick={() => { setCodeStep(null); setCode(''); setPassword(''); }}
                >
                  <ArrowLeft className="h-3 w-3" /> Back to User ID and password
                </button>
                <p className="text-center text-[11px] text-muted-foreground">
                  Lost your phone? Ask the administrator to reset your authenticator (Settings, User Control, Sign-in security).
                </p>
              </div>
            ) : (
            <form onSubmit={handleSubmit} className="space-y-5">
              <div className="space-y-2">
                <Label htmlFor="userId" className="text-sm font-medium">
                  User ID
                </Label>
                <div className="relative">
                  <User className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="userId"
                    type="text"
                    placeholder="Enter your User ID"
                    value={userId}
                    onChange={(e) => setUserId(e.target.value)}
                    className="pl-10 h-11"
                    autoComplete="username"
                  />
                </div>
              </div>
              
              <div className="space-y-2">
                <Label htmlFor="password" className="text-sm font-medium">
                  Password
                </Label>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <PasswordInput
                    id="password"
                    placeholder="Enter your password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="pl-10 h-11"
                    autoComplete="current-password"
                  />
                </div>
              </div>
              
              <Button
                type="submit"
                className="w-full h-11 font-medium"
                disabled={isLoading}
              >
                {isLoading ? (
                  <span className="flex items-center gap-2">
                    <span className="h-4 w-4 border-2 border-primary-foreground/30 border-t-primary-foreground rounded-full animate-spin" />
                    Signing in...
                  </span>
                ) : (
                  'Sign In'
                )}
              </Button>
            </form>
            )}

            {/* Forgot Password Links */}
            <div className={codeStep || ipWarning ? 'hidden' : 'mt-6 text-center space-y-2'}>
              <div>
                <ForgotPasswordDialog />
              </div>
              <div>
                <ClientForgotPasswordDialog />
              </div>
            </div>
            
            {/* Development notice */}
            {import.meta.env.DEV && (
              <div className="mt-6 p-4 bg-warning/10 rounded-lg border border-warning/30">
                <p className="text-xs font-medium text-warning mb-1 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Development Environment
                </p>
                <p className="text-xs text-muted-foreground">
                  Staff: Use name + "2026". Clients: Use GSTIN as both User ID and Password.
                  First login requires password change.
                </p>
              </div>
            )}
          </CardContent>
        </Card>
        
        <p className="text-center text-xs text-muted-foreground mt-4">
          © {new Date().getFullYear()} {brand.name}. All rights reserved.
        </p>
      </div>

      {/* First Login Password Change Dialog */}
      <ChangePasswordDialog
        open={showFirstLoginDialog}
        onOpenChange={setShowFirstLoginDialog}
        onPasswordChanged={handleFirstLoginPasswordChange}
        isFirstLogin={true}
        userName={pendingUserName}
      />
    </div>
  );
};

export default LoginPage;
