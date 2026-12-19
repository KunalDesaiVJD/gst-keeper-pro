import React, { useState } from 'react';
import { useDevice } from '@/lib/device';
import ItcPhone from '@/pages/phone/monthly/ItcPhone';
import { Receipt, Wallet } from 'lucide-react';
import { cn } from '@/lib/utils';
import { WS_PAGE, WS_TAB, WS_TAB_ACTIVE, WS_TABS_LIST } from '@/components/workspace/theme';
import ITCSummaryPage from './ITCSummaryPage';
import GstReceivableRecoPage from './GstReceivableRecoPage';

type TabType = 'itc-summary' | 'gst-receivable-reco';

interface TabConfig {
  id: TabType;
  label: string;
  icon: React.ElementType;
}

const TABS: TabConfig[] = [
  { id: 'itc-summary', label: 'ITC Summary', icon: Receipt },
  { id: 'gst-receivable-reco', label: 'GST Receivable Reco', icon: Wallet },
];

/**
 * /itc-summary (v3): the two tabs sit on the active tab's own header row
 * (PageHeader `tabs`), so the page carries one title, never a second one under
 * a separate tab strip.
 */
const ITCAndReceivableDesktop: React.FC = () => {
  const [activeTab, setActiveTab] = useState<TabType>('itc-summary');

  const headerTabs = (
    <div role="tablist" aria-label="ITC Summary and GST Receivable Reco" className={WS_TABS_LIST}>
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
            className={cn(WS_TAB, 'h-8 px-3', isActive && WS_TAB_ACTIVE)}
          >
            <Icon className="h-3.5 w-3.5" />
            <span>{tab.label}</span>
          </button>
        );
      })}
    </div>
  );

  return (
    <div className={WS_PAGE}>
      {activeTab === 'itc-summary' && <ITCSummaryPage headerTabs={headerTabs} />}
      {activeTab === 'gst-receivable-reco' && <GstReceivableRecoPage headerTabs={headerTabs} />}
    </div>
  );
};

// Below 768 px the phone view (Phase 3 of the phone app, src/pages/phone/monthly/).
const ITCAndReceivablePage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  return isPhoneLayout ? <ItcPhone /> : <ITCAndReceivableDesktop />;
};

export default ITCAndReceivablePage;
