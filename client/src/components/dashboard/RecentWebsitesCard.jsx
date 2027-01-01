import { Link } from 'react-router-dom';
import { ArrowRight, ExternalLink, Globe } from 'lucide-react';
import { Card, CardHeader } from '../ui/Card';
import EmptyState from '../ui/EmptyState';
import StatusBadge from '../common/StatusBadge';
import { toneForVerificationStatus, toneForWebsiteStatus } from '../../utils/statusTone';
import { formatDateShort } from '../../utils/format';

export default function RecentWebsitesCard({ websites, isLoading }) {
  const list = Array.isArray(websites) ? websites : null;

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Recent websites"
        description="Latest websites in your workspace."
        action={
          <Link
            to="/websites"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-700 transition-colors hover:text-brand-800"
          >
            View all
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        }
      />

      {isLoading ? (
        <div className="px-5 py-10 text-sm text-gray-500">Loading websites...</div>
      ) : list === null ? (
        <EmptyState
          icon={Globe}
          title="Websites unavailable"
          description="Website data could not be loaded. Use Refresh to try again."
        />
      ) : list.length === 0 ? (
        <EmptyState
          icon={Globe}
          title="No websites yet"
          description="Add a website to start tracking its status and audits."
          action={
            <Link
              to="/websites"
              className="inline-flex h-9 items-center justify-center gap-2 rounded-md bg-brand-600 px-3.5 text-sm font-medium text-white transition-colors hover:bg-brand-700"
            >
              Add website
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          }
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-gray-50">
              <tr>
                <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                  Website
                </th>
                <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                  Status
                </th>
                <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                  Verification
                </th>
                <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                  Score
                </th>
                <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                  Last audit
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 bg-white">
              {list.map((site) => (
                <tr key={site.id} className="hover:bg-gray-50/70">
                  <td className="px-5 py-3.5">
                    <div className="min-w-0 max-w-[320px]">
                      <Link
                        to={`/websites/${site.id}`}
                        className="block truncate text-sm font-medium text-gray-900 hover:text-brand-700"
                      >
                        {site.name}
                      </Link>
                      <a
                        href={site.url}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="mt-0.5 inline-flex max-w-full items-center gap-1 truncate text-xs text-gray-500 hover:text-brand-700"
                        title={site.url}
                      >
                        <span className="truncate">{site.url}</span>
                        <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                      </a>
                    </div>
                  </td>
                  <td className="px-5 py-3.5 whitespace-nowrap">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge value={site.status} tone={toneForWebsiteStatus(site.status)} />
                      {site.isPausedByPlan ? <StatusBadge tone="amber" label="Paused by plan" /> : null}
                    </div>
                  </td>
                  <td className="px-5 py-3.5 whitespace-nowrap">
                    <StatusBadge
                      value={site.verificationStatus}
                      tone={toneForVerificationStatus(site.verificationStatus)}
                    />
                  </td>
                  <td className="px-5 py-3.5 whitespace-nowrap text-sm tabular-nums font-medium text-gray-900">
                    {Number.isFinite(site.latestScore) ? (
                      <Link to={`/websites/${site.id}`} className="hover:text-brand-700">
                        {site.latestScore}/100
                      </Link>
                    ) : (
                      <span className="text-gray-400">—</span>
                    )}
                  </td>
                  <td className="px-5 py-3.5 whitespace-nowrap text-sm text-gray-600">
                    {site.lastAuditAt ? formatDateShort(site.lastAuditAt) : <span className="text-gray-400">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
