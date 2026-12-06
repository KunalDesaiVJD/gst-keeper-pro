import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { ExternalLink, Copy, Check, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { readPortalPassword } from '@/lib/portalSecrets';
import { WS_BTN } from '@/components/workspace/theme';

interface GSTPortalLinkProps {
  clientId: string;
  clientName?: string;
}

const GSTPortalLink: React.FC<GSTPortalLinkProps> = ({ clientId, clientName }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [credentials, setCredentials] = useState<{ userId: string; password: string } | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const fetchCredentials = async () => {
    setIsLoading(true);
    try {
      const { data, error } = await supabase
        .from('clients')
        .select('gst_user_id')
        .eq('id', clientId)
        .single();

      if (error) throw error;
      // The password from the private table (portalSecrets.ts), the read logged.
      const password = await readPortalPassword(clientId);

      if (data?.gst_user_id || password) {
        setCredentials({
          userId: data.gst_user_id || '',
          password: password || '',
        });
      } else {
        setCredentials(null);
      }
    } catch (error) {
      console.error('Error fetching credentials:', error);
      setCredentials(null);
    } finally {
      setIsLoading(false);
    }
  };

  const handleOpenDialog = () => {
    setIsOpen(true);
    fetchCredentials();
  };

  const handleCopy = async (text: string, field: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      toast.success(`${field} copied to clipboard`);
      setTimeout(() => setCopiedField(null), 2000);
    } catch (error) {
      toast.error('Failed to copy to clipboard');
    }
  };

  const handleOpenGSTPortal = () => {
    // Open GST portal in new tab
    window.open('https://services.gst.gov.in/services/login', '_blank');
    
    // Try to auto-fill using JavaScript (will only work if same origin, which it won't)
    // This is for future extension/browser compatibility
    if (credentials?.userId && credentials?.password) {
      // Store credentials temporarily for potential browser extension pickup
      sessionStorage.setItem('gst_auto_fill', JSON.stringify({
        userId: credentials.userId,
        password: credentials.password,
      }));
    }
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={handleOpenDialog}
        className={WS_BTN}
        title="Open GST Portal"
      >
        <ExternalLink className="h-3.5 w-3.5" />
        GST
      </Button>

      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>GST Portal Login</DialogTitle>
            <DialogDescription>
              {clientName ? `Credentials for ${clientName}` : 'GST Portal credentials for this client'}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            {isLoading ? (
              <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading credentials…
              </div>
            ) : credentials ? (
              <>
                <div className="space-y-2">
                  <Label>GST User ID</Label>
                  <div className="flex gap-2">
                    <Input
                      value={credentials.userId}
                      readOnly
                      className="font-mono"
                    />
                    <Button
                      variant="outline"
                      size="icon"
                      aria-label="Copy GST user ID"
                      onClick={() => handleCopy(credentials.userId, 'User ID')}
                    >
                      {copiedField === 'User ID' ? (
                        <Check className="h-4 w-4 text-success" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </Button>
                  </div>
                </div>

                <div className="space-y-2">
                  <Label>GST Password</Label>
                  <div className="flex gap-2">
                    <div className="flex-1">
                      <PasswordInput
                        value={credentials.password}
                        readOnly
                        className="font-mono"
                      />
                    </div>
                    <Button
                      variant="outline"
                      size="icon"
                      aria-label="Copy GST password"
                      onClick={() => handleCopy(credentials.password, 'Password')}
                    >
                      {copiedField === 'Password' ? (
                        <Check className="h-4 w-4 text-success" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </Button>
                  </div>
                </div>

                <div className="pt-2">
                  <Button onClick={handleOpenGSTPortal} className="w-full gap-2">
                    <ExternalLink className="h-4 w-4" />
                    Open GST Portal
                  </Button>
                  <p className="text-xs text-muted-foreground mt-2 text-center">
                    Copy the credentials above and paste them on the GST portal login page.
                  </p>
                </div>
              </>
            ) : (
              <div className="text-center py-4 space-y-4">
                <p className="text-muted-foreground">
                  No GST portal credentials found for this client.
                </p>
                <p className="text-xs text-muted-foreground">
                  You can add credentials in the Edit Client form.
                </p>
                <Button onClick={handleOpenGSTPortal} variant="outline" className="gap-2">
                  <ExternalLink className="h-4 w-4" />
                  Open GST Portal Anyway
                </Button>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
};

export default GSTPortalLink;
