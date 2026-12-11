import { Link, Outlet } from 'react-router-dom';
import { PackageCheck } from 'lucide-react';
import { useDeliveriesEnabled } from '@/hooks/useCompany';
import { EmptyState } from '@/components/ui/states';

/** Deliveries shows only while the owner has it turned on in Settings. */
export function RequireDeliveries() {
  const enabled = useDeliveriesEnabled();
  if (enabled) return <Outlet />;
  return (
    <div className="mx-auto max-w-md pt-10">
      <EmptyState
        icon={PackageCheck}
        title="Deliveries is turned off"
        description="Your deliveries are saved. Turn Deliveries back on in Settings to see them again."
        action={
          <Link to="/app/settings" className="inline-flex h-10 items-center rounded-xl bg-volt-500 px-4 text-sm font-bold text-navy-900 hover:bg-volt-400">
            Open Settings
          </Link>
        }
      />
    </div>
  );
}
