import React, { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { KeyRound, AlertCircle } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';

interface ForgotPasswordDialogProps {
  children?: React.ReactNode;
}

const ForgotPasswordDialog: React.FC<ForgotPasswordDialogProps> = ({ children }) => {
  const [open, setOpen] = useState(false);
  const [userId, setUserId] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async () => {
    if (!userId.trim()) {
      toast.error('Please enter your User ID (First Name).');
      return;
    }

    setIsSubmitting(true);

    try {
      // One call, signed out: the database finds the person and records the
      // request, and answers the same whether or not the name exists, so the
      // form cannot be used to list staff (trusted identity, Phase 0).
      const { error } = await (supabase.rpc as any)('staff_password_reset_request', {
        p_name: userId.trim(),
      });

      if (error) throw error;

      toast.success('Request Submitted', {
        description: 'If that User ID exists, the request has gone to your administrator, who will reset your password.',
      });

      setOpen(false);
      setUserId('');
    } catch (error: any) {
      console.error('Error submitting reset request:', error);
      toast.error('Failed to submit request. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {children || (
          <button className="text-sm text-primary hover:text-primary/80 hover:underline transition-colors">
            Forgot Password? (Employees Only)
          </button>
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-primary" />
            Request Password Reset
          </DialogTitle>
          <DialogDescription>
            Enter your User ID (First Name). Your administrator will be notified to reset your password.
          </DialogDescription>
        </DialogHeader>
        
        <div className="space-y-4 pt-4">
          <div className="flex items-start gap-2 p-3 bg-amber-500/10 rounded-lg border border-amber-500/30">
            <AlertCircle className="h-4 w-4 text-amber-600 mt-0.5 flex-shrink-0" />
            <p className="text-xs text-muted-foreground">
              <strong className="text-amber-600">Note:</strong> This is for Employees and GST Managers only. 
              Clients should contact their assigned accountant for password assistance.
            </p>
          </div>
          
          <div className="space-y-2">
            <Label htmlFor="userId">User ID (First Name)</Label>
            <Input
              id="userId"
              type="text"
              placeholder="Enter your User ID"
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
            />
          </div>
          
          <Button onClick={handleSubmit} className="w-full" disabled={isSubmitting}>
            {isSubmitting ? 'Submitting...' : 'Submit Reset Request'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default ForgotPasswordDialog;
