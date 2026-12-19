import React, { useState } from 'react';
import { useDevice } from '@/lib/device';
import TwoBPhone from '@/pages/phone/monthly/TwoBPhone';
import { FileText, Pause, FileSpreadsheet } from 'lucide-react';
import { cn } from '@/lib/utils';
import { PageHeader } from '@/components/layout/PageHeader';
import { WS_PAGE, WS_TABS_LIST, WS_TAB, WS_TAB_ACTIVE } from '@/components/workspace/theme';
import TwoBReconciliationPage from './TwoBReconciliationPage';
import SuspendedRecoPage from './SuspendedRecoPage';
import Import2BTab from './Import2BTab';

type TabType = '2b-reconciliation' | 'suspended-reco' | 'import-2b';

interface TabConfig {
  id: TabType;
  label: string;
  icon: React.ElementType;
}

const TABS: TabConfig[] = [
  { id: 'import-2b', label: 'Import 2B', icon: FileSpreadsheet },
  { id: '2b-reconciliation', label: '2B Reconciliation', icon: FileText },
  { id: 'suspended-reco', label: 'Suspended Reco', icon: Pause },
];

// v3 (19 Dec 2026): the three sections are a small segmented group on the
// header row; each section's own bar and actions sit under it, with no second
// page title.
const SEG_TAB = cn(WS_TAB, 'h-7 gap-1.5 px-3 text-xs');

const TwoBAndRCMDesktop: React.FC = () => {
  const [activeTab, setActiveTab] = useState<TabType>('import-2b');

  return (
    <div className={WS_PAGE}>
      <PageHeader
        compact
        title="2B and RCM"
        subtitle="Import, reconcile, suspended"
        icon={<FileText />}
        tabs={
          <div role="tablist" aria-label="2B and RCM sections" className={WS_TABS_LIST}>
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;

              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(SEG_TAB, isActive && WS_TAB_ACTIVE)}
                >
                  <Icon className="hidden h-3.5 w-3.5 sm:block" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        }
      />

      {/* Tab Content */}
      <div className="min-h-[calc(100vh-200px)]">
        {activeTab === '2b-reconciliation' && <TwoBReconciliationPage />}
        {activeTab === 'suspended-reco' && <SuspendedRecoPage />}
        {activeTab === 'import-2b' && <Import2BTab />}
      </div>
    </div>
  );
};

// Below 768 px the phone view (Phase 3 of the phone app, src/pages/phone/monthly/).
const TwoBAndRCMPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  return isPhoneLayout ? <TwoBPhone initial="import" /> : <TwoBAndRCMDesktop />;
};

export default TwoBAndRCMPage;
