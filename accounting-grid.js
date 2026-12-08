/**
 * Pure JavaScript Excel-like Grid (Zero external dependencies, 100% MIT/Custom)
 * Drop-in replacement for Handsontable in Accounting & Calculations.
 */
(function (global) {
    'use strict';

    let activeContextMenu = null;
    let activeFilterMenu = null;

    function closeFloatingMenus() {
        if (activeContextMenu) {
            activeContextMenu.remove();
            activeContextMenu = null;
        }
        if (activeFilterMenu) {
            activeFilterMenu.remove();
            activeFilterMenu = null;
        }
    }

    document.addEventListener('click', (e) => {
        if (activeContextMenu && !activeContextMenu.contains(e.target)) {
            activeContextMenu.remove();
            activeContextMenu = null;
        }
        if (activeFilterMenu && !activeFilterMenu.contains(e.target) && !e.target.closest('.acc-col-filter-btn')) {
            activeFilterMenu.remove();
            activeFilterMenu = null;
        }
    });

    function parseClipboardTSV(text) {
        if (!text) return [];
        const rows = [];
        let row = [];
        let cell = '';
        let inQuotes = false;
        const normalized = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');

        for (let i = 0; i < normalized.length; i++) {
            const ch = normalized[i];
            const next = normalized[i + 1];
            if (inQuotes) {
                if (ch === '"' && next === '"') {
                    cell += '"';
                    i++;
                } else if (ch === '"') {
                    inQuotes = false;
                } else {
                    cell += ch;
                }
            } else {
                if (ch === '"' && cell === '') {
                    inQuotes = true;
                } else if (ch === '\t') {
                    row.push(cell);
                    cell = '';
                } else if (ch === '\n') {
                    row.push(cell);
                    rows.push(row);
                    row = [];
                    cell = '';
                } else {
                    cell += ch;
                }
            }
        }
        if (cell !== '' || row.length > 0) {
            row.push(cell);
            rows.push(row);
        }
        // Trim single trailing empty newline added by Excel copy
        if (rows.length > 1 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') {
            rows.pop();
        }
        return rows;
    }

    function formatClipboardTSV(matrix) {
        return matrix.map(row =>
            row.map(v => {
                const s = (v === null || v === undefined) ? '' : String(v);
                if (s.includes('\t') || s.includes('\n') || s.includes('"')) {
                    return '"' + s.replace(/"/g, '""') + '"';
                }
                return s;
            }).join('\t')
        ).join('\n');
    }

    class AccountingGrid {
        constructor(container, options = {}) {
            if (!container) throw new Error('AccountingGrid container element not found.');
            this.container = container;
            this.options = options;
            this.columns = Array.isArray(options.columns) ? options.columns : [];
            this.rowHeaders = options.rowHeaders !== false;
            this.colHeaders = options.colHeaders !== false;
            this.minSpareRows = Math.max(0, parseInt(options.minSpareRows, 10) || 0);
            this.contextMenuEnabled = options.contextMenu !== false;
            this.filtersEnabled = Boolean(options.filters || options.dropdownMenu);
            this.searchEnabled = Boolean(options.search);
            this.nestedHeaders = Array.isArray(options.nestedHeaders) ? options.nestedHeaders : null;
            this.afterChange = typeof options.afterChange === 'function' ? options.afterChange : null;
            this.className = options.className || '';
            this.rowHeights = parseInt(options.rowHeights, 10) || 28;
            this.colWidthsConfig = options.colWidths || null;
            this.customColWidths = {};

            this.sourceData = [];
            this.hiddenRowSet = new Set();
            this.columnFilters = {}; // { colIdx: string }
            this.sortState = null; // { colIdx, dir: 'asc'|'desc' }
            this.searchQuery = '';
            this.selection = null; // { startRow, startCol, endRow, endCol }
            this.isSelecting = false;
            this.editingCell = null; // { row, col, input }

            this._initDOM();
            this._bindEvents();
            this.loadData(options.data || []);
        }

        _initDOM() {
            this.container.innerHTML = '';
            this.container.classList.add('acc-grid-host');

            this.scrollEl = document.createElement('div');
            this.scrollEl.className = 'acc-grid-scroll';
            this.scrollEl.tabIndex = 0;

            this.tableEl = document.createElement('table');
            this.tableEl.className = 'acc-grid-table'
                + (this.className ? ' ' + this.className : '')
                + (this.colWidthsConfig ? ' has-col-widths' : '');

            this.theadEl = document.createElement('thead');
            this.tbodyEl = document.createElement('tbody');
            this.tableEl.appendChild(this.theadEl);
            this.tableEl.appendChild(this.tbodyEl);
            this.scrollEl.appendChild(this.tableEl);
            this.container.appendChild(this.scrollEl);
        }

        _createEmptyRowObject() {
            const obj = {};
            this.columns.forEach(c => {
                if (c.data) obj[c.data] = null;
            });
            return obj;
        }

        _normalizeRow(row) {
            const obj = this._createEmptyRowObject();
            if (Array.isArray(row)) {
                this.columns.forEach((c, idx) => {
                    obj[c.data] = row[idx] !== undefined ? row[idx] : null;
                });
            } else if (row && typeof row === 'object') {
                this.columns.forEach(c => {
                    if (Object.prototype.hasOwnProperty.call(row, c.data)) {
                        obj[c.data] = row[c.data];
                    }
                });
            }
            return obj;
        }

        _isRowEmpty(rowObj) {
            if (!rowObj) return true;
            return this.columns.every(c => {
                const v = rowObj[c.data];
                return v === null || v === undefined || v === '';
            });
        }

        _ensureSpareRows() {
            if (this.minSpareRows <= 0) return;
            let trailingEmpty = 0;
            for (let i = this.sourceData.length - 1; i >= 0; i--) {
                if (this._isRowEmpty(this.sourceData[i])) trailingEmpty++;
                else break;
            }
            while (trailingEmpty < this.minSpareRows) {
                this.sourceData.push(this._createEmptyRowObject());
                trailingEmpty++;
            }
        }

        _getColWidth(colIdx) {
            if (this.customColWidths[colIdx]) return this.customColWidths[colIdx];
            if (typeof this.colWidthsConfig === 'function') return this.colWidthsConfig(colIdx);
            if (Array.isArray(this.colWidthsConfig) && this.colWidthsConfig[colIdx]) return this.colWidthsConfig[colIdx];
            return null;
        }

        _getNormalizedSelection() {
            if (!this.selection) return null;
            return {
                r1: Math.min(this.selection.startRow, this.selection.endRow),
                r2: Math.max(this.selection.startRow, this.selection.endRow),
                c1: Math.min(this.selection.startCol, this.selection.endCol),
                c2: Math.max(this.selection.startCol, this.selection.endCol)
            };
        }

        _isCellSelected(r, c) {
            const sel = this._getNormalizedSelection();
            if (!sel) return false;
            return r >= sel.r1 && r <= sel.r2 && c >= sel.c1 && c <= sel.c2;
        }

        _isActiveCell(r, c) {
            return this.selection && this.selection.startRow === r && this.selection.startCol === c;
        }

        _getVisibleRowIndices() {
            const activeColFilters = Object.entries(this.columnFilters).filter(([, q]) => q && q.trim() !== '');
            const indices = [];

            for (let i = 0; i < this.sourceData.length; i++) {
                if (this.hiddenRowSet.has(i)) continue;
                const rowObj = this.sourceData[i];
                if (activeColFilters.length > 0) {
                    const matchesAll = activeColFilters.every(([colIdxStr, filterStr]) => {
                        const col = this.columns[Number(colIdxStr)];
                        if (!col) return true;
                        const val = rowObj ? rowObj[col.data] : '';
                        return String(val == null ? '' : val).toLowerCase().includes(filterStr.toLowerCase());
                    });
                    if (!matchesAll) continue;
                }
                indices.push(i);
            }
            return indices;
        }

        loadData(rows) {
            this._commitActiveEdit(false);
            const list = Array.isArray(rows) ? rows : [];
            this.sourceData = list.map(r => this._normalizeRow(r));
            this.hiddenRowSet.clear();
            this._ensureSpareRows();
            this.selection = null;
            this.render();
        }

        render() {
            this._commitActiveEdit(true);
            const scrollTop = this.scrollEl ? this.scrollEl.scrollTop : 0;
            const scrollLeft = this.scrollEl ? this.scrollEl.scrollLeft : 0;
            this._renderHead();
            this._renderBody();
            if (this.scrollEl) {
                this.scrollEl.scrollTop = scrollTop;
                this.scrollEl.scrollLeft = scrollLeft;
            }
        }

        _renderHead() {
            this.theadEl.innerHTML = '';
            if (!this.colHeaders && !this.nestedHeaders) return;

            if (this.nestedHeaders && this.nestedHeaders.length > 0) {
                const lastHeaderRowIdx = this.nestedHeaders.length - 1;
                this.nestedHeaders.forEach((headerRow, rowIdx) => {
                    const tr = document.createElement('tr');
                    const isLastRow = rowIdx === lastHeaderRowIdx;
                    if (this.rowHeaders && rowIdx === 0) {
                        const cornerTh = document.createElement('th');
                        cornerTh.className = 'acc-row-header acc-corner-header';
                        cornerTh.rowSpan = this.nestedHeaders.length;
                        cornerTh.textContent = '#';
                        tr.appendChild(cornerTh);
                    }
                    let colCursor = 0;
                    headerRow.forEach(item => {
                        const th = document.createElement('th');
                        th.className = 'acc-col-header';
                        const span = (item && typeof item === 'object') ? Math.max(1, parseInt(item.colspan, 10) || 1) : 1;
                        const labelHtml = (item && typeof item === 'object')
                            ? (item.label || '')
                            : (item === undefined || item === null ? '' : String(item));
                        const colIdx = colCursor;
                        colCursor += span;

                        if (span > 1) {
                            th.colSpan = span;
                            th.innerHTML = labelHtml;
                        } else {
                            th.dataset.col = String(colIdx);
                            const w = this._getColWidth(colIdx);
                            if (w) {
                                th.style.width = w + 'px';
                                th.style.minWidth = w + 'px';
                                th.style.maxWidth = w + 'px';
                            }

                            const wrap = document.createElement('div');
                            wrap.className = 'acc-header-wrap';

                            const titleSpan = document.createElement('span');
                            titleSpan.className = 'acc-header-title';
                            titleSpan.innerHTML = labelHtml;
                            wrap.appendChild(titleSpan);

                            if (this.filtersEnabled && isLastRow && this.columns[colIdx]) {
                                const fBtn = document.createElement('button');
                                fBtn.type = 'button';
                                const isFiltered = Boolean(this.columnFilters[colIdx] && this.columnFilters[colIdx].trim());
                                fBtn.className = 'acc-col-filter-btn' + (isFiltered ? ' active' : '');
                                fBtn.title = 'Филтър / Сортиране';
                                fBtn.textContent = isFiltered ? '⏷*' : '▾';
                                fBtn.onclick = (ev) => {
                                    ev.stopPropagation();
                                    this._openColumnFilterMenu(colIdx, th);
                                };
                                wrap.appendChild(fBtn);
                            }

                            const resizer = document.createElement('span');
                            resizer.className = 'acc-col-resizer';
                            resizer.addEventListener('mousedown', (ev) => this._startResizeColumn(ev, colIdx, th));
                            wrap.appendChild(resizer);

                            th.appendChild(wrap);
                        }
                        tr.appendChild(th);
                    });
                    this.theadEl.appendChild(tr);
                });
                return;
            }

            const tr = document.createElement('tr');
            if (this.rowHeaders) {
                const thCorner = document.createElement('th');
                thCorner.className = 'acc-row-header acc-corner-header';
                thCorner.textContent = '';
                tr.appendChild(thCorner);
            }

            this.columns.forEach((col, colIdx) => {
                const th = document.createElement('th');
                th.className = 'acc-col-header';
                th.dataset.col = String(colIdx);

                const w = this._getColWidth(colIdx);
                if (w) {
                    th.style.width = w + 'px';
                    th.style.minWidth = w + 'px';
                    th.style.maxWidth = w + 'px';
                }

                const wrap = document.createElement('div');
                wrap.className = 'acc-header-wrap';

                const titleSpan = document.createElement('span');
                titleSpan.className = 'acc-header-title';
                titleSpan.textContent = col.title || col.data || '';
                wrap.appendChild(titleSpan);

                if (this.filtersEnabled) {
                    const fBtn = document.createElement('button');
                    fBtn.type = 'button';
                    const isFiltered = Boolean(this.columnFilters[colIdx] && this.columnFilters[colIdx].trim());
                    fBtn.className = 'acc-col-filter-btn' + (isFiltered ? ' active' : '');
                    fBtn.title = 'Филтър / Сортиране';
                    fBtn.textContent = isFiltered ? '⏷*' : '▾';
                    fBtn.onclick = (ev) => {
                        ev.stopPropagation();
                        this._openColumnFilterMenu(colIdx, th);
                    };
                    wrap.appendChild(fBtn);
                }

                const resizer = document.createElement('span');
                resizer.className = 'acc-col-resizer';
                resizer.addEventListener('mousedown', (ev) => this._startResizeColumn(ev, colIdx, th));
                wrap.appendChild(resizer);

                th.appendChild(wrap);
                tr.appendChild(th);
            });

            this.theadEl.appendChild(tr);
        }

        _renderBody() {
            const frag = document.createDocumentFragment();
            const visibleIndices = this._getVisibleRowIndices();
            const searchLower = this.searchQuery ? this.searchQuery.trim().toLowerCase() : '';

            visibleIndices.forEach((sourceRowIdx, visIdx) => {
                const rowObj = this.sourceData[sourceRowIdx];
                const tr = document.createElement('tr');
                tr.dataset.row = String(sourceRowIdx);
                tr.style.height = this.rowHeights + 'px';

                if (this.rowHeaders) {
                    const rTh = document.createElement('th');
                    rTh.className = 'acc-row-header';
                    rTh.textContent = String(visIdx + 1);
                    rTh.addEventListener('mousedown', (e) => {
                        if (e.button !== 0) return;
                        e.preventDefault();
                        this._commitActiveEdit(true);
                        this.selection = {
                            startRow: sourceRowIdx,
                            startCol: 0,
                            endRow: sourceRowIdx,
                            endCol: Math.max(0, this.columns.length - 1)
                        };
                        this._syncSelectionClasses();
                        this.scrollEl.focus({ preventScroll: true });
                    });
                    tr.appendChild(rTh);
                }

                this.columns.forEach((col, colIdx) => {
                    const td = document.createElement('td');
                    td.dataset.row = String(sourceRowIdx);
                    td.dataset.col = String(colIdx);

                    const w = this._getColWidth(colIdx);
                    if (w) {
                        td.style.width = w + 'px';
                        td.style.minWidth = w + 'px';
                        td.style.maxWidth = w + 'px';
                    }

                    const val = rowObj ? rowObj[col.data] : null;
                    this._applyCellDisplay(td, sourceRowIdx, colIdx, col, val);

                    if (col.readOnly) td.classList.add('htDimmed');
                    if (searchLower && val !== null && val !== undefined && String(val).toLowerCase().includes(searchLower)) {
                        td.classList.add('htSearchResult');
                    }
                    if (this._isCellSelected(sourceRowIdx, colIdx)) td.classList.add('acc-cell-selected');
                    if (this._isActiveCell(sourceRowIdx, colIdx)) td.classList.add('acc-cell-active');

                    tr.appendChild(td);
                });

                frag.appendChild(tr);
            });

            this.tbodyEl.innerHTML = '';
            this.tbodyEl.appendChild(frag);
        }

        _applyCellDisplay(td, rowIdx, colIdx, col, val) {
            td.className = '';
            if (typeof col.renderer === 'function') {
                col.renderer(this, td, rowIdx, colIdx, col.data, val, col);
            } else {
                td.textContent = (val === null || val === undefined) ? '' : String(val);
                if (col.type === 'numeric') td.classList.add('htRight');
            }
            if (val !== null && val !== undefined && String(val) !== '') {
                td.title = td.textContent || String(val);
            } else {
                td.title = '';
            }
        }

        _syncSelectionClasses() {
            const cells = this.tbodyEl.querySelectorAll('td[data-row][data-col]');
            cells.forEach(td => {
                const r = parseInt(td.dataset.row, 10);
                const c = parseInt(td.dataset.col, 10);
                td.classList.toggle('acc-cell-selected', this._isCellSelected(r, c));
                td.classList.toggle('acc-cell-active', this._isActiveCell(r, c));
            });
        }

        _bindEvents() {
            this.tbodyEl.addEventListener('mousedown', (e) => {
                const td = e.target.closest('td[data-row][data-col]');
                if (!td) return;
                if (e.target.tagName === 'INPUT') return;

                const r = parseInt(td.dataset.row, 10);
                const c = parseInt(td.dataset.col, 10);

                if (e.button === 2) {
                    // Right-click preserves multi-selection if inside it, otherwise selects clicked cell
                    if (!this._isCellSelected(r, c)) {
                        this._commitActiveEdit(true);
                        this.selection = { startRow: r, startCol: c, endRow: r, endCol: c };
                        this._syncSelectionClasses();
                    }
                    return;
                }
                if (e.button !== 0) return;

                closeFloatingMenus();
                this._commitActiveEdit(true);

                if (e.shiftKey && this.selection) {
                    this.selection.endRow = r;
                    this.selection.endCol = c;
                } else {
                    this.selection = { startRow: r, startCol: c, endRow: r, endCol: c };
                    this.isSelecting = true;
                }
                this._syncSelectionClasses();
                this.scrollEl.focus({ preventScroll: true });
            });

            this.tbodyEl.addEventListener('mouseover', (e) => {
                if (!this.isSelecting || !this.selection) return;
                const td = e.target.closest('td[data-row][data-col]');
                if (!td) return;
                const r = parseInt(td.dataset.row, 10);
                const c = parseInt(td.dataset.col, 10);
                if (this.selection.endRow !== r || this.selection.endCol !== c) {
                    this.selection.endRow = r;
                    this.selection.endCol = c;
                    this._syncSelectionClasses();
                }
            });

            document.addEventListener('mouseup', () => {
                this.isSelecting = false;
            });

            this.tbodyEl.addEventListener('dblclick', (e) => {
                const td = e.target.closest('td[data-row][data-col]');
                if (!td) return;
                const r = parseInt(td.dataset.row, 10);
                const c = parseInt(td.dataset.col, 10);
                this._startEditCell(r, c);
            });

            this.tbodyEl.addEventListener('contextmenu', (e) => {
                if (!this.contextMenuEnabled) return;
                const td = e.target.closest('td[data-row][data-col]');
                if (!td) return;
                e.preventDefault();
                const r = parseInt(td.dataset.row, 10);
                const c = parseInt(td.dataset.col, 10);
                this._openContextMenu(e.clientX, e.clientY, r, c);
            });

            this.scrollEl.addEventListener('keydown', (e) => {
                if (this.editingCell) return;
                if (!this.selection) return;

                const isMeta = e.ctrlKey || e.metaKey;
                if (isMeta && e.key.toLowerCase() === 'c') {
                    e.preventDefault();
                    this._copySelectionToClipboard();
                    return;
                }
                if (isMeta && e.key.toLowerCase() === 'x') {
                    e.preventDefault();
                    this._copySelectionToClipboard();
                    this._clearSelectionCells();
                    return;
                }
                if (isMeta && e.key.toLowerCase() === 'a') {
                    e.preventDefault();
                    this.selection = {
                        startRow: 0,
                        startCol: 0,
                        endRow: Math.max(0, this.sourceData.length - 1),
                        endCol: Math.max(0, this.columns.length - 1)
                    };
                    this._syncSelectionClasses();
                    return;
                }
                if (isMeta) return; // Allow Ctrl+V to trigger paste event

                if (e.key === 'Delete' || e.key === 'Backspace') {
                    e.preventDefault();
                    this._clearSelectionCells();
                    return;
                }
                if (e.key === 'F2') {
                    e.preventDefault();
                    this._startEditCell(this.selection.startRow, this.selection.startCol);
                    return;
                }
                if (e.key === 'Enter') {
                    e.preventDefault();
                    this._startEditCell(this.selection.startRow, this.selection.startCol);
                    return;
                }
                if (e.key === 'Tab') {
                    e.preventDefault();
                    this._moveSelection(0, e.shiftKey ? -1 : 1);
                    return;
                }
                if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
                    e.preventDefault();
                    const dr = e.key === 'ArrowUp' ? -1 : (e.key === 'ArrowDown' ? 1 : 0);
                    const dc = e.key === 'ArrowLeft' ? -1 : (e.key === 'ArrowRight' ? 1 : 0);
                    this._moveSelection(dr, dc, e.shiftKey);
                    return;
                }
                if (e.key.length === 1 && !e.altKey) {
                    e.preventDefault();
                    this._startEditCell(this.selection.startRow, this.selection.startCol, e.key);
                }
            });

            this.scrollEl.addEventListener('copy', (e) => {
                if (this.editingCell || !this.selection) return;
                const tsv = this._getSelectionTSV();
                if (tsv !== null && e.clipboardData) {
                    e.preventDefault();
                    e.clipboardData.setData('text/plain', tsv);
                }
            });

            this.scrollEl.addEventListener('paste', (e) => {
                if (this.editingCell || !this.selection) return;
                const text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
                if (!text) return;
                e.preventDefault();
                this._pasteTSV(text);
            });
        }

        _moveSelection(dr, dc, extend = false) {
            if (!this.selection) return;
            const visible = this._getVisibleRowIndices();
            if (visible.length === 0) return;

            const curRow = extend ? this.selection.endRow : this.selection.startRow;
            const curCol = extend ? this.selection.endCol : this.selection.startCol;
            let visPos = visible.indexOf(curRow);
            if (visPos === -1) visPos = 0;

            const nextVisPos = Math.max(0, Math.min(visible.length - 1, visPos + dr));
            const nextRow = visible[nextVisPos];
            const nextCol = Math.max(0, Math.min(this.columns.length - 1, curCol + dc));

            if (extend) {
                this.selection.endRow = nextRow;
                this.selection.endCol = nextCol;
            } else {
                this.selection = { startRow: nextRow, startCol: nextCol, endRow: nextRow, endCol: nextCol };
            }
            this._syncSelectionClasses();
            const td = this.tbodyEl.querySelector(`td[data-row="${nextRow}"][data-col="${nextCol}"]`);
            if (td && td.scrollIntoView) td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }

        _startEditCell(rowIdx, colIdx, initialTypedChar = null) {
            const col = this.columns[colIdx];
            if (!col || col.readOnly) return;
            const td = this.tbodyEl.querySelector(`td[data-row="${rowIdx}"][data-col="${colIdx}"]`);
            if (!td) return;

            this._commitActiveEdit(true);
            const rowObj = this.sourceData[rowIdx] || this._createEmptyRowObject();
            const currentVal = rowObj[col.data];

            const inp = document.createElement('input');
            inp.type = 'text';
            inp.className = 'acc-cell-editor';
            inp.value = initialTypedChar !== null ? initialTypedChar : (currentVal === null || currentVal === undefined ? '' : String(currentVal));

            td.innerHTML = '';
            td.appendChild(inp);
            this.editingCell = { row: rowIdx, col: colIdx, input: inp };

            inp.focus();
            if (initialTypedChar === null) {
                inp.select();
            } else {
                const len = inp.value.length;
                inp.setSelectionRange(len, len);
            }

            inp.addEventListener('keydown', (ev) => {
                if (ev.key === 'Enter') {
                    ev.preventDefault();
                    ev.stopPropagation();
                    this._commitActiveEdit(true);
                    this._moveSelection(ev.shiftKey ? -1 : 1, 0);
                    this.scrollEl.focus({ preventScroll: true });
                } else if (ev.key === 'Tab') {
                    ev.preventDefault();
                    ev.stopPropagation();
                    this._commitActiveEdit(true);
                    this._moveSelection(0, ev.shiftKey ? -1 : 1);
                    this.scrollEl.focus({ preventScroll: true });
                } else if (ev.key === 'Escape') {
                    ev.preventDefault();
                    ev.stopPropagation();
                    this._commitActiveEdit(false);
                    this.scrollEl.focus({ preventScroll: true });
                }
            });

            inp.addEventListener('blur', () => {
                if (this.editingCell && this.editingCell.input === inp) {
                    this._commitActiveEdit(true);
                }
            });
        }

        _commitActiveEdit(save) {
            if (!this.editingCell) return;
            const { row, col, input } = this.editingCell;
            this.editingCell = null;

            const colDef = this.columns[col];
            const td = this.tbodyEl.querySelector(`td[data-row="${row}"][data-col="${col}"]`);

            if (save && colDef && !colDef.readOnly) {
                const newVal = input.value === '' ? null : input.value;
                const rowObj = this.sourceData[row];
                const oldVal = rowObj ? rowObj[colDef.data] : null;
                const oldNorm = oldVal === undefined ? null : oldVal;
                if (String(oldNorm ?? '') !== String(newVal ?? '')) {
                    if (!this.sourceData[row]) this.sourceData[row] = this._createEmptyRowObject();
                    this.sourceData[row][colDef.data] = newVal;
                    this._ensureSpareRows();
                    if (td) this._refreshCellTD(td, row, col);
                    if (this.afterChange) this.afterChange([[row, colDef.data, oldNorm, newVal]], 'edit');
                    return;
                }
            }
            if (td) this._refreshCellTD(td, row, col);
        }

        _refreshCellTD(td, rowIdx, colIdx) {
            const col = this.columns[colIdx];
            const rowObj = this.sourceData[rowIdx];
            const val = rowObj ? rowObj[col.data] : null;
            this._applyCellDisplay(td, rowIdx, colIdx, col, val);
            if (col.readOnly) td.classList.add('htDimmed');
            const searchLower = this.searchQuery ? this.searchQuery.trim().toLowerCase() : '';
            if (searchLower && val !== null && val !== undefined && String(val).toLowerCase().includes(searchLower)) {
                td.classList.add('htSearchResult');
            }
            if (this._isCellSelected(rowIdx, colIdx)) td.classList.add('acc-cell-selected');
            if (this._isActiveCell(rowIdx, colIdx)) td.classList.add('acc-cell-active');
        }

        _clearSelectionCells() {
            const sel = this._getNormalizedSelection();
            if (!sel) return;
            const visibleSet = new Set(this._getVisibleRowIndices());
            const changes = [];
            for (let r = sel.r1; r <= sel.r2; r++) {
                if (!visibleSet.has(r)) continue;
                const rowObj = this.sourceData[r];
                if (!rowObj) continue;
                for (let c = sel.c1; c <= sel.c2; c++) {
                    const col = this.columns[c];
                    if (!col || col.readOnly) continue;
                    const oldVal = rowObj[col.data] ?? null;
                    if (oldVal !== null && oldVal !== '') {
                        rowObj[col.data] = null;
                        changes.push([r, col.data, oldVal, null]);
                    }
                }
            }
            if (changes.length > 0) {
                this.render();
                if (this.afterChange) this.afterChange(changes, 'edit');
            }
        }

        _getSelectionTSV() {
            const sel = this._getNormalizedSelection();
            if (!sel) return null;
            const visibleSet = new Set(this._getVisibleRowIndices());
            const matrix = [];
            for (let r = sel.r1; r <= sel.r2; r++) {
                if (!visibleSet.has(r)) continue;
                const rowObj = this.sourceData[r] || {};
                const rowVals = [];
                for (let c = sel.c1; c <= sel.c2; c++) {
                    const col = this.columns[c];
                    rowVals.push(col ? (rowObj[col.data] ?? '') : '');
                }
                matrix.push(rowVals);
            }
            return formatClipboardTSV(matrix);
        }

        async _copySelectionToClipboard() {
            const tsv = this._getSelectionTSV();
            if (tsv === null) return;
            try {
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    await navigator.clipboard.writeText(tsv);
                }
            } catch (e) {
                // Handled by native copy event fallback
            }
        }

        _pasteTSV(rawText) {
            const parsed = parseClipboardTSV(rawText);
            if (!parsed || parsed.length === 0) return;
            const sel = this._getNormalizedSelection();
            const startRow = sel ? sel.r1 : 0;
            const startCol = sel ? sel.c1 : 0;

            const visibleIndices = this._getVisibleRowIndices();
            const startVisPos = visibleIndices.indexOf(startRow);
            const useVisibleMapping = (startVisPos !== -1);

            if (!useVisibleMapping) {
                const neededRows = startRow + parsed.length;
                while (this.sourceData.length < neededRows) {
                    this.sourceData.push(this._createEmptyRowObject());
                }
            }

            const changes = [];
            let lastTargetRow = startRow;
            parsed.forEach((pRow, dr) => {
                let targetRow;
                if (useVisibleMapping) {
                    if (startVisPos + dr < visibleIndices.length) {
                        targetRow = visibleIndices[startVisPos + dr];
                    } else {
                        this.sourceData.push(this._createEmptyRowObject());
                        targetRow = this.sourceData.length - 1;
                    }
                } else {
                    targetRow = startRow + dr;
                }
                lastTargetRow = targetRow;
                const rowObj = this.sourceData[targetRow];
                pRow.forEach((cellVal, dc) => {
                    const targetCol = startCol + dc;
                    if (targetCol >= this.columns.length) return;
                    const col = this.columns[targetCol];
                    if (!col || col.readOnly) return;
                    const oldVal = rowObj[col.data] ?? null;
                    const newVal = cellVal === '' ? null : cellVal;
                    if (String(oldVal ?? '') !== String(newVal ?? '')) {
                        rowObj[col.data] = newVal;
                        changes.push([targetRow, col.data, oldVal, newVal]);
                    }
                });
            });

            this._ensureSpareRows();
            this.selection = {
                startRow,
                startCol,
                endRow: lastTargetRow,
                endCol: Math.min(this.columns.length - 1, startCol + (parsed[0]?.length || 1) - 1)
            };
            this.render();
            if (changes.length > 0 && this.afterChange) {
                this.afterChange(changes, 'paste');
            }
        }

        _openContextMenu(x, y, rowIdx, colIdx) {
            closeFloatingMenus();
            const menu = document.createElement('div');
            menu.className = 'acc-context-menu';

            const addItem = (label, onClick, danger = false) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'acc-context-item' + (danger ? ' danger' : '');
                btn.textContent = label;
                btn.onclick = () => {
                    closeFloatingMenus();
                    onClick();
                };
                menu.appendChild(btn);
            };

            addItem('➕ Вмъкни ред отгоре', () => {
                this.sourceData.splice(rowIdx, 0, this._createEmptyRowObject());
                if (this.hiddenRowSet && this.hiddenRowSet.size > 0) {
                    const nextHidden = new Set();
                    this.hiddenRowSet.forEach(idx => nextHidden.add(idx >= rowIdx ? idx + 1 : idx));
                    this.hiddenRowSet = nextHidden;
                }
                this.selection = { startRow: rowIdx, startCol: colIdx, endRow: rowIdx, endCol: colIdx };
                this.render();
                if (this.afterChange) this.afterChange([[rowIdx, null, null, null]], 'insertRow');
            });
            addItem('➕ Вмъкни ред отдолу', () => {
                const insAt = rowIdx + 1;
                this.sourceData.splice(insAt, 0, this._createEmptyRowObject());
                if (this.hiddenRowSet && this.hiddenRowSet.size > 0) {
                    const nextHidden = new Set();
                    this.hiddenRowSet.forEach(idx => nextHidden.add(idx >= insAt ? idx + 1 : idx));
                    this.hiddenRowSet = nextHidden;
                }
                this.selection = { startRow: insAt, startCol: colIdx, endRow: insAt, endCol: colIdx };
                this.render();
                if (this.afterChange) this.afterChange([[insAt, null, null, null]], 'insertRow');
            });
            addItem('🗑️ Изтрий ред(ове)', () => {
                const sel = this._getNormalizedSelection();
                const r1 = sel ? sel.r1 : rowIdx;
                const r2 = sel ? sel.r2 : rowIdx;
                const visibleSet = new Set(this._getVisibleRowIndices());
                const rowsToDelete = [];
                for (let r = r1; r <= r2; r++) {
                    if (visibleSet.has(r)) rowsToDelete.push(r);
                }
                if (rowsToDelete.length === 0) return;

                const deleteSet = new Set(rowsToDelete);
                const nextHidden = new Set();
                const nextSourceData = [];
                for (let i = 0; i < this.sourceData.length; i++) {
                    if (deleteSet.has(i)) continue;
                    const newIdx = nextSourceData.length;
                    nextSourceData.push(this.sourceData[i]);
                    if (this.hiddenRowSet && this.hiddenRowSet.has(i)) {
                        nextHidden.add(newIdx);
                    }
                }
                this.sourceData = nextSourceData;
                this.hiddenRowSet = nextHidden;
                this._ensureSpareRows();
                this.selection = null;
                this.render();
                if (this.afterChange) this.afterChange([[rowsToDelete[0], null, null, null]], 'removeRow');
            }, true);
            addItem('🧹 Изчисти избраните клетки', () => this._clearSelectionCells());
            addItem('📋 Копирай (Ctrl+C)', () => this._copySelectionToClipboard());
            addItem('📥 Постави от клипборда', async () => {
                try {
                    if (navigator.clipboard && navigator.clipboard.readText) {
                        const txt = await navigator.clipboard.readText();
                        if (txt) this._pasteTSV(txt);
                    }
                } catch (err) {
                    if (typeof Swal !== 'undefined') {
                        Swal.fire('Подсказка', 'Натиснете Ctrl+V директно в избраната клетка.', 'info');
                    }
                }
            });

            document.body.appendChild(menu);
            const rect = menu.getBoundingClientRect();
            const left = Math.min(x, window.innerWidth - rect.width - 10);
            const top = Math.min(y, window.innerHeight - rect.height - 10);
            menu.style.left = Math.max(8, left) + 'px';
            menu.style.top = Math.max(8, top) + 'px';
            activeContextMenu = menu;
        }

        _openColumnFilterMenu(colIdx, thEl) {
            closeFloatingMenus();
            const col = this.columns[colIdx];
            if (!col) return;

            const pop = document.createElement('div');
            pop.className = 'acc-filter-popover';

            const title = document.createElement('div');
            title.className = 'acc-filter-title';
            title.textContent = col.title || col.data;
            pop.appendChild(title);

            const sortAscBtn = document.createElement('button');
            sortAscBtn.type = 'button';
            sortAscBtn.className = 'acc-filter-sort-btn';
            sortAscBtn.textContent = '🔼 Сортирай А → Я / 0 → 9';
            sortAscBtn.onclick = () => {
                this._sortByColumn(colIdx, 'asc');
                closeFloatingMenus();
            };
            pop.appendChild(sortAscBtn);

            const sortDescBtn = document.createElement('button');
            sortDescBtn.type = 'button';
            sortDescBtn.className = 'acc-filter-sort-btn';
            sortDescBtn.textContent = '🔽 Сортирай Я → А / 9 → 0';
            sortDescBtn.onclick = () => {
                this._sortByColumn(colIdx, 'desc');
                closeFloatingMenus();
            };
            pop.appendChild(sortDescBtn);

            const inp = document.createElement('input');
            inp.type = 'text';
            inp.className = 'form-control form-control-sm mt-2';
            inp.placeholder = 'Филтрирай по текст...';
            inp.value = this.columnFilters[colIdx] || '';
            pop.appendChild(inp);

            const actions = document.createElement('div');
            actions.className = 'd-flex justify-content-between mt-2';
            actions.style.gap = '6px';

            const applyBtn = document.createElement('button');
            applyBtn.type = 'button';
            applyBtn.className = 'btn btn-sm btn-primary flex-fill';
            applyBtn.textContent = 'Филтрирай';
            applyBtn.onclick = () => {
                const v = inp.value.trim();
                if (v) this.columnFilters[colIdx] = v;
                else delete this.columnFilters[colIdx];
                closeFloatingMenus();
                this.render();
            };

            const clearBtn = document.createElement('button');
            clearBtn.type = 'button';
            clearBtn.className = 'btn btn-sm btn-outline-secondary';
            clearBtn.textContent = 'Изчисти';
            clearBtn.onclick = () => {
                delete this.columnFilters[colIdx];
                closeFloatingMenus();
                this.render();
            };

            inp.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') applyBtn.click();
                if (e.key === 'Escape') closeFloatingMenus();
            });

            actions.appendChild(applyBtn);
            actions.appendChild(clearBtn);
            pop.appendChild(actions);

            document.body.appendChild(pop);
            const thRect = thEl.getBoundingClientRect();
            const popRect = pop.getBoundingClientRect();
            pop.style.left = Math.max(8, Math.min(thRect.left, window.innerWidth - popRect.width - 10)) + 'px';
            pop.style.top = (thRect.bottom + 4) + 'px';
            activeFilterMenu = pop;
            inp.focus();
        }

        _sortByColumn(colIdx, dir) {
            const col = this.columns[colIdx];
            if (!col) return;
            this._commitActiveEdit(true);
            this.selection = null;
            const hiddenObjs = new Set();
            if (this.hiddenRowSet && this.hiddenRowSet.size > 0) {
                this.hiddenRowSet.forEach(idx => {
                    if (this.sourceData[idx]) hiddenObjs.add(this.sourceData[idx]);
                });
            }
            const nonEmpty = [];
            const empty = [];
            this.sourceData.forEach(r => {
                if (this._isRowEmpty(r)) empty.push(r);
                else nonEmpty.push(r);
            });
            nonEmpty.sort((a, b) => {
                const va = a[col.data] ?? '';
                const vb = b[col.data] ?? '';
                const na = parseFloat(String(va).replace(',', '.'));
                const nb = parseFloat(String(vb).replace(',', '.'));
                if (!isNaN(na) && !isNaN(nb) && String(va).trim() !== '' && String(vb).trim() !== '') {
                    return dir === 'asc' ? na - nb : nb - na;
                }
                return dir === 'asc'
                    ? String(va).localeCompare(String(vb), 'bg')
                    : String(vb).localeCompare(String(va), 'bg');
            });
            this.sourceData = nonEmpty.concat(empty);
            if (hiddenObjs.size > 0) {
                const nextHidden = new Set();
                this.sourceData.forEach((r, idx) => {
                    if (hiddenObjs.has(r)) nextHidden.add(idx);
                });
                this.hiddenRowSet = nextHidden;
            }
            this._ensureSpareRows();
            this.render();
        }

        _startResizeColumn(e, colIdx, thEl) {
            e.preventDefault();
            e.stopPropagation();
            const startX = e.clientX;
            const startWidth = thEl.getBoundingClientRect().width;
            const onMove = (mv) => {
                const nextW = Math.max(45, Math.round(startWidth + (mv.clientX - startX)));
                this.customColWidths[colIdx] = nextW;
                this.theadEl.querySelectorAll(`th[data-col="${colIdx}"]`).forEach(th => {
                    th.style.width = nextW + 'px';
                    th.style.minWidth = nextW + 'px';
                    th.style.maxWidth = nextW + 'px';
                });
                this.tbodyEl.querySelectorAll(`td[data-col="${colIdx}"]`).forEach(td => {
                    td.style.width = nextW + 'px';
                    td.style.minWidth = nextW + 'px';
                    td.style.maxWidth = nextW + 'px';
                });
            };
            const onUp = () => {
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onUp);
            };
            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onUp);
        }

        // ============================================================
        // Compatibility API (drop-in parity with existing accounting.js)
        // ============================================================
        getSettings() {
            return { columns: this.columns };
        }

        getSourceData() {
            this._commitActiveEdit(true);
            return this.sourceData;
        }

        getSourceDataAtRow(rowIdx) {
            return this.sourceData[rowIdx] || null;
        }

        countSourceRows() {
            return this.sourceData.length;
        }

        getData() {
            this._commitActiveEdit(true);
            return this.sourceData.map(rowObj =>
                this.columns.map(c => (rowObj && rowObj[c.data] !== undefined) ? rowObj[c.data] : null)
            );
        }

        setDataAtRowProp(changes, source = 'calc') {
            const list = Array.isArray(changes) ? changes : [];
            const applied = [];
            list.forEach(([rowIdx, prop, newVal]) => {
                if (!this.sourceData[rowIdx]) return;
                const oldVal = this.sourceData[rowIdx][prop] ?? null;
                if (oldVal !== newVal) {
                    this.sourceData[rowIdx][prop] = newVal;
                    applied.push([rowIdx, prop, oldVal, newVal]);
                    const colIdx = this.columns.findIndex(c => c.data === prop);
                    if (colIdx !== -1) {
                        const td = this.tbodyEl.querySelector(`td[data-row="${rowIdx}"][data-col="${colIdx}"]`);
                        if (td) this._refreshCellTD(td, rowIdx, colIdx);
                    }
                }
            });
            if (applied.length > 0 && source !== 'calc' && this.afterChange) {
                this.afterChange(applied, source);
            }
        }

        deselectCell() {
            this._commitActiveEdit(true);
            this.selection = null;
            this._syncSelectionClasses();
        }

        clearAllColumnFilters() {
            this.columnFilters = {};
        }

        getPlugin(name) {
            const self = this;
            if (name === 'search') {
                return {
                    query(q) {
                        self.searchQuery = String(q || '');
                    }
                };
            }
            if (name === 'hiddenRows') {
                return {
                    hideRows(rows) {
                        (rows || []).forEach(r => self.hiddenRowSet.add(r));
                    },
                    showRows(rows) {
                        (rows || []).forEach(r => self.hiddenRowSet.delete(r));
                    }
                };
            }
            return null;
        }
    }

    AccountingGrid.createEmptyRows = function (count) {
        const arr = [];
        for (let i = 0; i < (count || 0); i++) arr.push({});
        return arr;
    };

    global.AccountingGrid = AccountingGrid;
})(window);
