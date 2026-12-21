import { useEffect, useRef, useState } from 'react';
import { X } from '@/components/icons';
import { Button } from '@/components/motion/button/base';
import { Loader } from '@/components/motion/loader';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/motion/select';
import { getChatModels, setChatModel } from './agent-session-api';
import type { ChatModelCatalog, ChatModelSelection } from './chat-protocol';

export function effortLabel(effort: string) {
  return effort === 'xhigh' ? 'Extra high' : effort.replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase());
}

export function modelLabel(model: string) {
  return model.replace(/^(?:GPT[- ]?)(?=\d)/i, '').replace(/(?<=\d)-(?=[a-z])/i, ' ')
    .replace(/\b(sol|astra|terra|luna)\b/gi, (name) => name[0].toUpperCase() + name.slice(1).toLowerCase());
}

export default function AgentModelPicker({ id, onClose }: { id: string; onClose: () => void }) {
  const [catalog, setCatalog] = useState<ChatModelCatalog | null>(null);
  const [selection, setSelection] = useState<ChatModelSelection | undefined>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const [openSelect, setOpenSelect] = useState<'model' | 'mode' | 'effort' | null>(null);
  const popup = useRef<HTMLElement>(null);
  useEffect(() => {
    const request = new AbortController();
    getChatModels(id, request.signal).then((result) => {
      if (request.signal.aborted) return;
      setCatalog(result);
      setSelection(result.selection);
    }).catch((problem) => {
      if (!request.signal.aborted) setError(problem instanceof Error ? problem.message : 'Could not load models.');
    });
    return () => request.abort();
  }, [id, revision]);

  const current = catalog?.models.find((item) => item.id === selection?.model);
  const modelOptions = (catalog?.models ?? []).map((item) => ({ value: item.id, label: modelLabel(item.label) }));
  const modes = [{ value: 'default', label: 'Work' }, { value: 'plan', label: 'Plan' }];
  const efforts = [{ value: 'default', label: 'Default' }, ...(current?.efforts ?? []).map((item) => ({
    value: item, label: effortLabel(item),
  }))];
  async function apply() {
    if (!current || !selection || saving) return;
    setSaving(true);
    setError('');
    try {
      await setChatModel(id, selection);
      onClose();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not switch models.');
      setSaving(false);
    }
  }

  return (
    <section ref={popup} className="chat-model-picker">
      <header className="chat-popover-header">
        <strong>Model</strong>
        <Button size="icon" variant="ghost" className="size-7" aria-label="Close model settings" onClick={onClose} disabled={saving}><X size={15} /></Button>
      </header>
      {!catalog && !error && <div className="chat-popup-status"><Loader variant="spinner" size={14} /> Loading models</div>}
      {catalog?.models.length ? (
        <form className="chat-model-form" onSubmit={(event) => { event.preventDefault(); void apply(); }}>
          <div className="chat-model-field">
            <Select
              value={selection?.model}
              open={openSelect === 'model'}
              onOpenChange={(next) => setOpenSelect(next ? 'model' : null)}
              disabled={saving}
              onValueChange={(nextId) => {
                const next = catalog.models.find((item) => item.id === nextId);
                if (!next) return;
                setSelection((previous) => ({
                  model: next.id, effort: previous?.model === next.id ? previous.effort : next.defaultEffort, mode: previous?.mode,
                }));
              }}
            >
              <SelectTrigger aria-label="Model" className="agent-select"><SelectValue placeholder="Choose a model" /></SelectTrigger>
              <SelectContent>{modelOptions.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="chat-model-settings">
            {catalog.modes && selection && (
              <div className="chat-model-field"><span>Mode</span>
                <Select
                  value={selection.mode ?? 'default'}
                  open={openSelect === 'mode'}
                  onOpenChange={(next) => setOpenSelect(next ? 'mode' : null)}
                  disabled={saving}
                  onValueChange={(mode) => setSelection({ ...selection, mode: mode === 'plan' ? 'plan' : 'default' })}
                >
                  <SelectTrigger aria-label="Mode" className="agent-select"><SelectValue /></SelectTrigger>
                  <SelectContent>{modes.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            {current && selection && current.efforts.length > 0 && (
              <div className="chat-model-field"><span>Reasoning</span>
                <Select
                  value={selection.effort ?? current.defaultEffort ?? 'default'}
                  open={openSelect === 'effort'}
                  onOpenChange={(next) => setOpenSelect(next ? 'effort' : null)}
                  disabled={saving}
                  onValueChange={(effort) => setSelection({ ...selection, effort: !effort || effort === 'default' ? undefined : effort })}
                >
                  <SelectTrigger aria-label="Reasoning" className="agent-select"><SelectValue /></SelectTrigger>
                  <SelectContent>{efforts.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
          </div>
          <footer><Button type="submit" size="sm" disabled={!current || saving}>{saving ? 'Applying…' : 'Apply'}</Button></footer>
        </form>
      ) : catalog && <p className="chat-popup-status">The CLI returned no available models.</p>}
      {error && <p className="session-error" role="alert">{error} {!catalog && (
        <Button size="sm" variant="ghost" onClick={() => { setError(''); setRevision((value) => value + 1); }}>Retry</Button>
      )}</p>}
    </section>
  );
}
