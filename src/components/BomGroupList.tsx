import React, { useMemo, useState } from 'react';
import {
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { useProjectStore } from '../core/store/useProjectStore';

export const BomGroupList: React.FC = () => {
  const bomGroups = useProjectStore((s) => s.bomGroups);
  const solderedMap = useProjectStore((s) => s.solderedMap);
  const selectedDesignator = useProjectStore((s) => s.selectedDesignator);
  const highlightedGroupKey = useProjectStore((s) => s.highlightedGroupKey);
  const searchQuery = useProjectStore((s) => s.searchQuery);
  const filterStatus = useProjectStore((s) => s.filterStatus);
  const filterCurrentLayerOnly = useProjectStore((s) => s.filterCurrentLayerOnly);
  const cameraLayer = useProjectStore((s) => s.cameraLayer);
  const lockedLayer = useProjectStore((s) => s.lockedLayer);

  const setSearchQuery = useProjectStore((s) => s.setSearchQuery);
  const setFilterStatus = useProjectStore((s) => s.setFilterStatus);
  const setFilterCurrentLayerOnly = useProjectStore((s) => s.setFilterCurrentLayerOnly);
  const setHighlightedGroupKey = useProjectStore((s) => s.setHighlightedGroupKey);
  const selectComponent = useProjectStore((s) => s.selectComponent);
  const setGroupSoldered = useProjectStore((s) => s.setGroupSoldered);

  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const activeLayer = lockedLayer ?? cameraLayer;

  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    return bomGroups
      .map((group) => {
        const matchingComps = group.components.filter((c) => {
          if (filterCurrentLayerOnly && c.layer !== activeLayer) return false;
          const isSoldered = Boolean(solderedMap[c.designator]);
          if (filterStatus === 'soldered' && !isSoldered) return false;
          if (filterStatus === 'unsoldered' && isSoldered) return false;

          if (!q) return true;
          return (
            c.designator.toLowerCase().includes(q) ||
            c.comment.toLowerCase().includes(q) ||
            c.lcscPart.toLowerCase().includes(q) ||
            c.footprint.toLowerCase().includes(q) ||
            (c.manufacturerPart ?? '').toLowerCase().includes(q)
          );
        });
        return {
          ...group,
          visibleComponents: matchingComps,
        };
      })
      .filter((g) => g.visibleComponents.length > 0);
  }, [bomGroups, solderedMap, searchQuery, filterStatus, filterCurrentLayerOnly, activeLayer]);

  const toggleExpand = (groupKey: string) => {
    setExpandedKeys((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }));
  };

  return (
    <aside className="panel panel-left">
      <div className="panel-header">
        <div className="panel-title-row">
          <h2 className="panel-title">BOM 按货号分组 ({filteredGroups.length})</h2>
          {highlightedGroupKey && (
            <button
              className="btn btn-ghost btn-sm"
              style={{ height: 22, padding: '0 6px', fontSize: 11 }}
              onClick={() => setHighlightedGroupKey(highlightedGroupKey)}
            >
              取消高亮
            </button>
          )}
        </div>

        <div className="search-box">
          <Search size={14} className="search-icon" />
          <input
            id="bom-search-input"
            type="text"
            className="search-input"
            placeholder="搜位号 / 型号 / 立创货号 / 封装..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button className="search-clear" onClick={() => setSearchQuery('')} title="清空搜索">
              <X size={13} />
            </button>
          )}
        </div>

        <div className="filter-row">
          <button
            className={`filter-chip ${filterStatus === 'all' ? 'active' : ''}`}
            onClick={() => setFilterStatus('all')}
          >
            全部
          </button>
          <button
            className={`filter-chip ${filterStatus === 'unsoldered' ? 'active' : ''}`}
            onClick={() => setFilterStatus('unsoldered')}
          >
            未焊
          </button>
          <button
            className={`filter-chip ${filterStatus === 'soldered' ? 'active' : ''}`}
            onClick={() => setFilterStatus('soldered')}
          >
            已焊
          </button>
          <button
            className={`filter-chip ${filterCurrentLayerOnly ? 'active' : ''}`}
            onClick={() => setFilterCurrentLayerOnly(!filterCurrentLayerOnly)}
            title="仅显示当前 3D 视角朝向面的元器件"
          >
            仅 {activeLayer}
          </button>
        </div>
      </div>

      <div className="panel-body">
        {filteredGroups.length === 0 ? (
          <div className="empty-hint">
            {bomGroups.length === 0
              ? '请拖入 BOM 与坐标文件以生成器件清单'
              : '没有符合当前筛选条件的器件'}
          </div>
        ) : (
          <div className="bom-list">
            {filteredGroups.map((group) => {
              const isHighlighted = highlightedGroupKey === group.groupKey;
              const isExpanded =
                expandedKeys[group.groupKey] ??
                (isHighlighted || Boolean(searchQuery.trim()));
              const solderedCount = group.components.filter((c) => solderedMap[c.designator]).length;
              const allDone = solderedCount === group.components.length && group.components.length > 0;

              return (
                <div
                  key={group.groupKey}
                  className={`bom-card ${isHighlighted ? 'highlighted' : ''} ${
                    allDone ? 'completed' : ''
                  }`}
                >
                  <div
                    className="bom-card-head"
                    onClick={() => {
                      setHighlightedGroupKey(group.groupKey);
                      setExpandedKeys((prev) => ({ ...prev, [group.groupKey]: true }));
                    }}
                  >
                    <div className="bom-card-top">
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 5, minWidth: 0 }}>
                        <button
                          className="btn-ghost"
                          style={{
                            border: 'none',
                            padding: 0,
                            marginTop: 2,
                            cursor: 'pointer',
                            color: 'var(--text-muted)',
                            display: 'flex',
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleExpand(group.groupKey);
                          }}
                          aria-label="展开位号"
                        >
                          {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        </button>
                        <span className="bom-comment">{group.comment}</span>
                      </div>
                      <span className={`bom-count-pill mono ${allDone ? 'done' : ''}`}>
                        {solderedCount}/{group.components.length}
                      </span>
                    </div>

                    <div className="bom-meta-row" style={{ paddingLeft: 19 }}>
                      {group.lcscPart ? (
                        <span className="tag tag-lcsc mono">{group.lcscPart}</span>
                      ) : (
                        <span className="tag">无货号</span>
                      )}
                      {group.footprint && <span className="tag mono">{group.footprint}</span>}
                      {isHighlighted && (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                            color: 'var(--accent-cyan)',
                            fontSize: 10.5,
                            fontWeight: 600,
                          }}
                        >
                          <Sparkles size={11} />
                          全板高亮
                        </span>
                      )}
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="bom-card-expanded">
                      <div className="designator-grid">
                        {group.visibleComponents.map((comp) => {
                          const isSelected = selectedDesignator === comp.designator;
                          const isDone = Boolean(solderedMap[comp.designator]);
                          return (
                            <button
                              key={comp.designator}
                              className={`des-chip ${isSelected ? 'selected' : ''} ${
                                isDone ? 'soldered' : ''
                              }`}
                              onClick={() =>
                                selectComponent(comp.designator, {
                                  focus: true,
                                  highlightGroup: true,
                                })
                              }
                              title={`${comp.designator} · ${comp.layer} · 点击聚焦 3D 视角`}
                            >
                              {isDone && <Check size={11} />}
                              <span>{comp.designator}</span>
                              <span
                                className="des-layer-dot"
                                style={{
                                  color: comp.layer === 'TOP' ? '#7dd3fc' : '#fde047',
                                }}
                              >
                                {comp.layer === 'TOP' ? 'T' : 'B'}
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      <div className="group-actions">
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          点击位号自动聚焦并翻面
                        </span>
                        {allDone ? (
                          <button
                            className="btn btn-sm btn-ghost"
                            onClick={() => setGroupSoldered(group.groupKey, false)}
                          >
                            <RotateCcw size={11} />
                            重置本组
                          </button>
                        ) : (
                          <button
                            className="btn btn-sm btn-emerald"
                            onClick={() => setGroupSoldered(group.groupKey, true)}
                          >
                            <CheckCheck size={12} />
                            整组标为已焊
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
};
