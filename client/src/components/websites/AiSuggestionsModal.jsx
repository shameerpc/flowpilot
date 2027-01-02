import { useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles, CheckCircle2, Info, AlertTriangle, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from '../common/Modal';
import Button from '../ui/Button';
import Alert from '../ui/Alert';
import LoadingSpinner from '../common/LoadingSpinner';
import ErrorState from '../common/ErrorState';
import StatusBadge from '../common/StatusBadge';
import { aiSuggestionService } from '../../services/aiSuggestionService';
import { formatDate, getApiErrorCode, getApiErrorMessage } from '../../utils/format';

const FOCUS_OPTIONS = [
  { value: 'all', label: 'All categories' },
  { value: 'seo', label: 'SEO improvements' },
  { value: 'performance', label: 'Performance' },
  { value: 'security', label: 'Security best practices' },
  { value: 'accessibility', label: 'Accessibility' },
  { value: 'content', label: 'Content' },
];

const CATEGORY_LABELS = {
  seo: 'SEO',
  performance: 'Performance',
  security: 'Security',
  accessibility: 'Accessibility',
  content: 'Content',
};

const BASIS_META = {
  verified_metadata: {
    label: 'Verified metadata',
    tone: 'green',
    icon: CheckCircle2,
  },
  ai_recommendation: {
    label: 'AI recommendation',
    tone: 'dark',
    icon: Sparkles,
  },
  manual_verification_required: {
    label: 'Manual check required',
    tone: 'amber',
    icon: AlertTriangle,
  },
};

const PRIORITY_TONES = {
  high: 'red',
  medium: 'amber',
  low: 'slate',
};

export default function AiSuggestionsModal({ isOpen, website, onClose }) {
  const [history, setHistory] = useState([]);
  const [configured, setConfigured] = useState(true);
  const [selectedRunId, setSelectedRunId] = useState(null);
  const [focus, setFocus] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [loadedKey, setLoadedKey] = useState(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [generateError, setGenerateError] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);

  const websiteId = website?.id || null;
  const activeKey = isOpen && websiteId ? `${websiteId}:${reloadKey}` : null;
  const isLoading = Boolean(activeKey && loadedKey !== activeKey);
  const requestRef = useRef(0);

  useEffect(() => {
    if (!activeKey || !websiteId) return undefined;

    const requestId = ++requestRef.current;
    let active = true;

    const fetchHistory = async () => {
      try {
        const response = await aiSuggestionService.list(websiteId, { limit: 10 });
        if (!active || requestId !== requestRef.current) return;

        const data = response?.data || {};
        const runs = Array.isArray(data.history) ? data.history : [];
        setHistory(runs);
        setConfigured(data.configured !== false);
        setSelectedRunId(runs[0]?.id ?? null);
        setLoadError(null);
      } catch (error) {
        if (!active || requestId !== requestRef.current) return;
        setLoadError(getApiErrorMessage(error, 'Unable to load AI suggestions.'));
      } finally {
        if (active && requestId === requestRef.current) {
          setLoadedKey(activeKey);
        }
      }
    };

    fetchHistory();

    return () => {
      active = false;
    };
  }, [activeKey, websiteId]);

  const activeRun = useMemo(() => {
    if (history.length === 0) return null;
    return history.find((run) => run.id === selectedRunId) || history[0];
  }, [history, selectedRunId]);

  const filteredItems = useMemo(() => {
    const items = activeRun?.suggestions || [];
    if (categoryFilter === 'all') return items;
    return items.filter((item) => item.category === categoryFilter);
  }, [activeRun, categoryFilter]);

  const handleClose = () => {
    if (isGenerating) return;
    requestRef.current += 1;
    setGenerateError(null);
    setLoadError(null);
    setCategoryFilter('all');
    onClose();
  };

  const handleRetry = () => {
    setLoadError(null);
    setReloadKey((k) => k + 1);
  };

  const handleGenerate = async () => {
    if (!websiteId || isGenerating) return;
    setIsGenerating(true);
    setGenerateError(null);

    try {
      const response = await aiSuggestionService.generate(websiteId, { focus });
      const created = response?.data?.suggestion;
      if (created?.id) {
        setHistory((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
        setSelectedRunId(created.id);
        setCategoryFilter('all');
      }
      const remaining = response?.data?.usage?.remainingAudits;
      toast.success(
        typeof remaining === 'number'
          ? `AI suggestions generated (${remaining} monthly audit${remaining === 1 ? '' : 's'} remaining).`
          : 'AI suggestions generated.'
      );
    } catch (error) {
      const code = getApiErrorCode(error);
      if (code === 'AI_NOT_CONFIGURED') {
        setConfigured(false);
      }
      const message = getApiErrorMessage(error, 'Unable to generate AI suggestions.');
      setGenerateError(message);
      toast.error(message);
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={website ? `AI suggestions — ${website.name}` : 'AI suggestions'}
      description="Contextual recommendations based strictly on verified website metadata (no automated crawl yet)."
      maxWidth="max-w-3xl"
    >
      <div className="space-y-5">
        {/* Controls */}
        <div className="flex flex-col gap-3 rounded-md border border-gray-200 bg-gray-50 p-3.5 sm:flex-row sm:items-end sm:justify-between">
          <div className="w-full sm:max-w-xs">
            <label htmlFor="ai-focus-select" className="mb-1.5 block text-xs font-medium text-gray-700">
              Suggestion focus
            </label>
            <select
              id="ai-focus-select"
              value={focus}
              onChange={(e) => setFocus(e.target.value)}
              disabled={isGenerating}
              className="block h-9 w-full rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-900 outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-600/15 disabled:opacity-60"
            >
              {FOCUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <Button
            onClick={handleGenerate}
            loading={isGenerating}
            disabled={isGenerating || isLoading || !configured}
            icon={Sparkles}
          >
            {isGenerating ? 'Generating...' : 'Generate suggestions'}
          </Button>
        </div>

        {!configured ? (
          <Alert tone="warning" title="AI suggestions unavailable">
            No AI API key is configured on the server yet (set <code>AI_PROVIDER</code> and <code>AI_API_KEY</code>). Existing history remains readable below.
          </Alert>
        ) : null}

        {generateError ? <Alert tone="error">{generateError}</Alert> : null}

        {isLoading ? (
          <div className="flex justify-center py-10">
            <LoadingSpinner label="Loading suggestion history..." />
          </div>
        ) : loadError ? (
          <ErrorState
            title="Could not load suggestions"
            message={loadError}
            onRetry={handleRetry}
            retryLabel="Retry"
          />
        ) : !activeRun ? (
          <div className="rounded-md border border-dashed border-gray-300 bg-white px-5 py-10 text-center">
            <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-md border border-gray-200 bg-gray-50 text-gray-500">
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="text-sm font-semibold text-gray-900">No suggestions yet</p>
            <p className="mt-1 text-sm text-gray-500">
              Choose a focus area and click Generate suggestions to receive tailored recommendations.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {/* History switcher */}
            {history.length > 1 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 pb-3">
                <label htmlFor="ai-history-select" className="text-xs font-medium text-gray-600">
                  Saved runs ({history.length})
                </label>
                <select
                  id="ai-history-select"
                  value={activeRun.id}
                  onChange={(e) => {
                    setSelectedRunId(e.target.value);
                    setCategoryFilter('all');
                  }}
                  className="h-8 rounded-md border border-gray-300 bg-white px-2.5 text-xs text-gray-700 outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-600/15"
                >
                  {history.map((run) => (
                    <option key={run.id} value={run.id}>
                      {formatDate(run.createdAt)} — {run.focus === 'all' ? 'All' : CATEGORY_LABELS[run.focus] || run.focus} ({run.suggestions.length})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            {/* Verified facts vs AI summary */}
            <div className="rounded-md border border-gray-200 bg-white p-4">
              <div className="flex items-start gap-2.5">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-gray-500" aria-hidden="true" />
                <div className="min-w-0 flex-1 space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                    Verified website metadata
                  </p>
                  <ul className="space-y-1 text-xs text-gray-700">
                    {activeRun.verifiedFacts.map((fact) => (
                      <li key={fact} className="flex items-start gap-2">
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-600" aria-hidden="true" />
                        <span>{fact}</span>
                      </li>
                    ))}
                  </ul>
                  {activeRun.summary ? (
                    <p className="border-t border-gray-100 pt-2 text-xs leading-relaxed text-gray-600">
                      <span className="font-medium text-gray-900">AI summary:</span> {activeRun.summary}
                    </p>
                  ) : null}
                  <p className="text-[11px] text-gray-400">
                    Generated {formatDate(activeRun.createdAt)} · Model: {activeRun.model}
                  </p>
                </div>
              </div>
            </div>

            {/* Category filter chips */}
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter suggestions by category">
              {['all', 'seo', 'performance', 'security', 'accessibility', 'content'].map((cat) => {
                const count =
                  cat === 'all'
                    ? activeRun.suggestions.length
                    : activeRun.suggestions.filter((item) => item.category === cat).length;
                if (cat !== 'all' && count === 0) return null;
                const active = categoryFilter === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      active
                        ? 'border-brand-600 bg-brand-50 text-brand-800'
                        : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    {cat === 'all' ? 'All' : CATEGORY_LABELS[cat]} ({count})
                  </button>
                );
              })}
            </div>

            {/* Recommendation cards */}
            <div className="space-y-3">
              {filteredItems.map((item, idx) => {
                const basis = BASIS_META[item.basis] || BASIS_META.ai_recommendation;
                return (
                  <article
                    key={`${item.category}-${item.title}-${idx}`}
                    className="rounded-md border border-gray-200 bg-white p-4"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge tone="slate" label={CATEGORY_LABELS[item.category] || item.category} />
                      <StatusBadge
                        tone={PRIORITY_TONES[item.priority] || 'slate'}
                        label={`${item.priority.charAt(0).toUpperCase() + item.priority.slice(1)} priority`}
                      />
                      <StatusBadge tone={basis.tone} label={basis.label} />
                    </div>
                    <h3 className="mt-2.5 text-sm font-semibold text-gray-900">{item.title}</h3>
                    <p className="mt-1 text-sm leading-relaxed text-gray-600">{item.recommendation}</p>
                    {item.verificationNote ? (
                      <p className="mt-2 border-t border-gray-100 pt-2 text-xs text-gray-500">
                        <span className="font-medium text-gray-700">How to verify:</span> {item.verificationNote}
                      </p>
                    ) : null}
                  </article>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 border-t border-gray-200 pt-4">
          <Button
            variant="ghost"
            size="sm"
            icon={RefreshCw}
            onClick={handleRetry}
            disabled={isLoading || isGenerating}
          >
            Reload history
          </Button>
          <Button variant="secondary" onClick={handleClose} disabled={isGenerating}>
            Close
          </Button>
        </div>
      </div>
    </Modal>
  );
}
