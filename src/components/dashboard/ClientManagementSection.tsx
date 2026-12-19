import React, { useState, useEffect, useCallback } from 'react';
import { startLivePoll, LIVE_POLL } from '@/lib/livePoll';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/gstr9/badge';
import { RowMenu, TableCard } from '@/components/page';
import { WS_TABLE_WRAP, WS_TABLE, WS_TH, WS_TD, WS_TR } from '@/components/workspace/theme';
import { cn } from '@/lib/utils';
import {
  Pencil,
  Trash2,
  Building2,
  Loader2,
  Phone
} from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { describeClientDeleteError } from '@/lib/clientDeleteError';
import { toast } from 'sonner';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { TableEmptyState } from '@/components/ui/table-empty-state';
import { useAuth } from '@/contexts/AuthContext';

interface Client {
  id: string;
  name: string;
  gstin: string;
  mobile: string | null;
  email: string | null;
  registration_type: string;
  selected_returns: string[] | null;
}

const ClientManagementSection: React.FC = () => {
  const navigate = useNavigate();
  const { canAddEditClients, canDeleteClients } = useAuth();
  const confirm = useConfirm();
  const [searchTerm, setSearchTerm] = useState('');
  const [clients, setClients] = useState<Client[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const fetchClients = useCallback(async () => {
    const { data, error } = await supabase
      .from('clients')
      .select('id, name, gstin, mobile, email, registration_type, selected_returns')
      .order('name');
    
    if (error) {
      console.error('Error fetching clients:', error);
      toast.error('Failed to load clients');
      return;
    }
    setClients(data || []);
    setIsLoading(false);
  }, []);

  useEffect(() => {
    fetchClients();

    const channel = supabase
      .channel('client-mgmt-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'clients' }, () => {
        fetchClients();
      })
      .subscribe();
    // Realtime no longer delivers under the session-gated RLS: poll as well.
    const stop = startLivePoll(fetchClients, LIVE_POLL.list);

    return () => {
      stop();
      supabase.removeChannel(channel);
    };
  }, [fetchClients]);

  const handleDeleteClient = async (id: string, name: string) => {
    const ok = await confirm({
      title: 'Delete client?',
      description: `"${name}" and its associated records will be permanently removed. This cannot be undone.`,
      destructive: true,
      confirmText: 'Delete',
    });
    if (!ok) return;

    const { error } = await supabase
      .from('clients')
      .delete()
      .eq('id', id);

    if (error) {
      toast.error('Failed to delete client: ' + describeClientDeleteError(error));
    } else {
      toast.success('Client deleted successfully');
      fetchClients();
    }
  };

  const filteredClients = clients.filter(client =>
    client.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
    client.gstin.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const showActions = canAddEditClients() || canDeleteClients();

  // v3: a table card with the search in its header; Add client sits in the
  // Dashboard's header; the red row delete moved into the row menu.
  return (
    <TableCard
      title={
        <span className="flex items-center gap-2">
          <Building2 className="h-4 w-4 text-primary" />
          Clients
        </span>
      }
      description={`${clients.length} in the database`}
      search={{ value: searchTerm, onChange: setSearchTerm, placeholder: 'Search by name or GSTIN', width: 260 }}
      bodyClassName="px-0 pb-0"
      footer={filteredClients.length > 10 ? (
        <div className="flex items-center gap-2">
          <span>10 of {filteredClients.length} shown</span>
          <span className="flex-1" />
          <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => navigate('/clients')}>
            View all {filteredClients.length} clients
          </Button>
        </div>
      ) : undefined}
    >
      {isLoading ? (
        <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </div>
      ) : filteredClients.length === 0 ? (
        <div className="p-4">
          <TableEmptyState
            icon={<Building2 className="h-6 w-6" />}
            title={clients.length === 0 ? 'No clients yet' : 'No matching clients'}
            description={
              clients.length === 0
                ? 'Add your first client to start tracking GST filings.'
                : 'Try a different name or GSTIN.'
            }
          />
        </div>
      ) : (
        <div className={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
          <table className={cn(WS_TABLE, 'min-w-[640px]')}>
            <thead>
              <tr>
                <th className={cn(WS_TH, 'sticky left-0 z-20 bg-muted')}>Client</th>
                <th className={WS_TH}>GSTIN</th>
                <th className={WS_TH}>Mobile</th>
                <th className={WS_TH}>Registration</th>
                {showActions && <th className={cn(WS_TH, 'w-20 text-center')}>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {filteredClients.slice(0, 10).map((client) => (
                <tr key={client.id} className={WS_TR}>
                  <td className={cn(WS_TD, 'sticky left-0 z-10 bg-card')}>
                    <span className="flex items-center gap-2">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/10">
                        <Building2 className="h-3.5 w-3.5 text-primary" />
                      </span>
                      <span className="font-medium">{client.name}</span>
                    </span>
                  </td>
                  <td className={cn(WS_TD, 'font-mono text-xs')}>{client.gstin}</td>
                  <td className={cn(WS_TD, 'whitespace-nowrap text-xs text-muted-foreground')}>
                    {client.mobile && (
                      <span className="flex items-center gap-1"><Phone className="h-3 w-3" />{client.mobile}</span>
                    )}
                  </td>
                  <td className={WS_TD}>
                    <Badge variant="outline" className="whitespace-nowrap text-[10px] font-medium">{client.registration_type}</Badge>
                  </td>
                  {showActions && (
                    <td className={cn(WS_TD, 'py-0.5 text-center')}>
                      <div className="flex items-center justify-center gap-0.5">
                        {canAddEditClients() && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            title="Edit client"
                            aria-label={`Edit client ${client.name}`}
                            onClick={() => navigate(`/edit-client/${client.id}`)}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        <RowMenu
                          label={`More actions for ${client.name}`}
                          heading={client.name}
                          items={[{
                            key: 'delete', label: 'Delete client', icon: <Trash2 />, destructive: true, hidden: !canDeleteClients(),
                            onSelect: () => void handleDeleteClient(client.id, client.name),
                          }]}
                        />
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </TableCard>
  );
};

export default ClientManagementSection;
