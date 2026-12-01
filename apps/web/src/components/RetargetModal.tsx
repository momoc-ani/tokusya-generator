import { useMemo, useState } from 'react';
import type { ConversationSummary, DesignDoc, RetargetReport, VehicleSpec } from '@tokusya/shared';
import { api } from '../api';

interface Props {
  design: DesignDoc;
  vehicle: VehicleSpec;
  vehicles: VehicleSpec[];
  onClose: () => void;
  onCreated: (design: DesignDoc, conversation: ConversationSummary) => void;
  onError: (message: string) => void;
}

export function RetargetModal({ design, vehicle, vehicles, onClose, onCreated, onError }: Props) {
  const targets = useMemo(() => vehicles.filter((v) => v.id !== design.vehicleId), [vehicles, design.vehicleId]);
  const [targetId, setTargetId] = useState(targets[0]?.id ?? '');
  const [report, setReport] = useState<RetargetReport | null>(null);
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState<'preview' | 'create' | ''>('');

  const preview = async () => {
    setBusy('preview');
    setReport(null);
    try {
      const res = await api.retarget(design.id, { vehicleId: targetId, dryRun: true });
      setReport(res.report);
      setSummary(res.summary);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy('');
    }
  };

  const create = async () => {
    setBusy('create');
    try {
      const res = await api.retarget(design.id, { vehicleId: targetId });
      if (!res.design || !res.conversation) throw new Error('适配结果缺少新稿或会话');
      onCreated(res.design, res.conversation);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>换车适配</h2>
          <button className="ghost-btn" onClick={onClose}>
            关闭
          </button>
        </div>
        <div className="modal-body">
          <p className="calib-hint">
            当前：{vehicle.name} → 目标车系。固定毫米元素（签名、门号）保宽；跟随面的元素按新车身比例重新落位；
            目标车没有的板件会标为待人工定位。会生成一份新设计稿，原稿保留。
          </p>

          <div className="retarget-targets">
            {targets.map((v) => (
              <button
                key={v.id}
                className={`retarget-option ${v.id === targetId ? 'active' : ''}`}
                onClick={() => {
                  setTargetId(v.id);
                  setReport(null);
                  setSummary('');
                }}
              >
                <strong>{v.name}</strong>
                <span>
                  {(v.dimensions?.length ?? v.targetLength * 1000)} mm · 轴距 {v.dimensions?.wheelbase ?? '—'} mm
                </span>
                <span className="retarget-panels">
                  {(v.panels ?? []).map((p) => p.name).join(' / ') || '无板件资料'}
                </span>
              </button>
            ))}
          </div>

          {report && (
            <div className="retarget-report">
              <div className="retarget-summary">{summary}</div>
              {report.resizedFixedMm.length > 0 && (
                <div className="retarget-block">
                  <h3>保宽（物理尺寸不变）</h3>
                  {report.resizedFixedMm.map((r) => (
                    <div key={r.decal} className="retarget-row">
                      <span>{r.decal}</span>
                      <span className="retarget-ok">{r.widthMm} mm</span>
                    </div>
                  ))}
                </div>
              )}
              {report.scaled.length > 0 && (
                <div className="retarget-block">
                  <h3>按新车身比例落位</h3>
                  <div className="retarget-chips">
                    {report.scaled.map((name) => (
                      <span key={name} className="chip">
                        {name}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {report.remappedPanels.length > 0 && (
                <div className="retarget-block">
                  <h3>换到对应板件</h3>
                  {report.remappedPanels.map((r) => (
                    <div key={r.decal} className="retarget-row">
                      <span>{r.decal}</span>
                      <span className="retarget-ok">{r.panelId}</span>
                    </div>
                  ))}
                </div>
              )}
              {report.missingPanels.length > 0 && (
                <div className="retarget-block">
                  <h3>目标车没有对应板件</h3>
                  {report.missingPanels.map((r) => (
                    <div key={r.decal} className="retarget-row warn">
                      <span>{r.decal}</span>
                      <span>{r.reason}</span>
                    </div>
                  ))}
                </div>
              )}
              {report.warnings.length > 0 && (
                <div className="retarget-block">
                  <h3>需要重做</h3>
                  {report.warnings.map((w) => (
                    <div key={w} className="retarget-row warn">
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="modal-foot">
          <button className="ghost-btn" onClick={preview} disabled={busy !== '' || !targetId}>
            {busy === 'preview' ? '计算中…' : '预览适配'}
          </button>
          <button className="primary-btn" onClick={create} disabled={busy !== '' || !report}>
            {busy === 'create' ? '生成中…' : '生成新设计稿'}
          </button>
        </div>
      </div>
    </div>
  );
}