import { placed, type Place } from "@/domain/vault/order";
import { SearchField } from "@/components/ui/SearchField";
import { uuid } from "@/lib/uuid";
import {
  ArrowDown,
  ArrowUp,
  Calendar,
  CalendarDays,
  ChartColumn,
  Check,
  CheckSquare,
  ClipboardList,
  Clock,
  Columns3,
  Fingerprint,
  Download,
  File,
  FileText,
  Folder,
  Hash,
  History,
  LayoutGrid,
  Link2,
  List,
  Paperclip,
  Pin,
  PinOff,
  LayoutDashboard,
  Plus,
  Search,
  Sigma,
  Table2,
  Trash2,
  Type,
  Upload,
  User,
  X,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { rememberTableText } from "@/app/table-index";
import { openEventDay, refText, withChoices } from "@/app/table-refs";
import { usePermissions } from "@/app/permissions";
import { useDesktopWindows } from "@/app/desktop-windows";
import { appFromTable } from "@/server/app.functions";
import { PERMISSION } from "@/domain/permissions";
import type { CellLabels, EventWhen, RefChoice } from "@/server/table-refs";
import { computeFormulas, type FormulaRun } from "@/domain/vault/formula";
import { fetchSharedTree } from "@/app/shared-open";
import { useSharedView } from "@/app/shared-view";
import { useVault } from "@/app/vault/store";
import { syncVault } from "@/app/vault/sync";
import { createPortal } from "react-dom";
import { Modal } from "@/components/ui/Modal";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { usePlacement } from "@/components/ui/use-placement";
import { uploadVaultFile } from "@/app/files";
import {
  allowsMultiple,
  cellRefs,
  chosenOptions,
  clampWidth,
  compareKeys,
  MAX_WIDTH,
  MIN_WIDTH,
  FIELD_TYPES,
  guessType,
  isMultiple,
  isRefType,
  isVaultRef,
  parseCsv,
  pickerValue,
  plainCell,
  refKey,
  sortKey,
  csvCell,
  toCsv,
  type CellRef,
  type CellValue,
  type FieldType,
  type RefType,
  type TableField,
  type TableForm,
  type TableLayout,
  type TableRow,
  type VaultRef,
  type ViewMode,
} from "@/domain/vault/table";
import {
  tableAddRows,
  tableAttach,
  tableChanges,
  tableDeleteField,
  tableMoveField,
  tableDeleteRows,
  tableOpen,
  tableShownColumns,
  tableSaveField,
  tableSaveLayout,
  tableUpdateCell,
  tableUpdateRows,
} from "@/server/table.functions";
import { RowHistoryDialog, TableBoards } from "./TableBoards";
import { RefChooser } from "./RefChooser";
import { SelectionBar, SetValueDialog } from "./TableSelection";
import { FormDialog } from "./TableForm";
import type { Reader } from "./TableDashboard";
import { cellText } from "./cell-text";
import { useTargets, type Target } from "./table-targets";
import { t } from "@/app/i18n";
import { rowsText } from "@/domain/count";
import { Contained } from "@/components/ui/Failure";
import { usePrinter } from "@/app/print";
import { copyText } from "@/lib/clipboard";

/** Most tables have none: its code comes when it is opened. */
const TablePdf = lazy(() => import("./TablePdf").then((module) => ({ default: module.TablePdf })));
const TableDashboard = lazy(() =>
  import("./TableDashboard").then((module) => ({ default: module.TableDashboard })),
);

/**
 * Typed data-table columns and rows, edited cell by cell. Save each change immediately and
 * refresh other users' changes every ten seconds. Link columns reference documents and
 * portfolios in the same personal or shared workspace vault.
 */

const ROW_HEIGHT = 36;
const OVERSCAN = 12;
const POLL_MS = 10_000;
/** How long the row another view led to stays lit. */
const LIT_MS = 2500;

const TYPE_LABEL: Record<FieldType, string> = {
  text: "Texto",
  identifier: "Identificador",
  number: "Número",
  date: "Fecha",
  time: "Hora",
  select: "Selección",
  checkbox: "Casilla",
  link: "Vínculo a la bóveda",
  relation: "Relación",
  user: "Usuario de Grafito",
  event: "Evento",
  file: "Adjunto",
  formula: "Fórmula",
};

const TYPE_ICON: Record<FieldType, typeof Type> = {
  text: Type,
  identifier: Fingerprint,
  number: Hash,
  date: CalendarDays,
  time: Clock,
  select: List,
  checkbox: CheckSquare,
  link: Link2,
  relation: Table2,
  user: User,
  event: Calendar,
  file: Paperclip,
  formula: Sigma,
};

const WIDTH: Record<FieldType, number> = {
  text: 220,
  identifier: 200,
  number: 120,
  date: 140,
  time: 120,
  select: 160,
  checkbox: 90,
  link: 260,
  relation: 220,
  user: 200,
  event: 320,
  file: 220,
  formula: 160,
};

/** Without capitals or accents, as everywhere in Grafito. */
/** The column of the boxes that choose rows. */
const SELECT_WIDTH = 64;
/** The most of the width the columns that stay in sight take. */
const MAX_PINNED = 0.7;

type Pin = { left: number; last: boolean };
/** Its look is in styles.css: it covers what passes under it. */
const PINNED = "pinned-cell";
const pinProps = (pin: Pin | undefined) =>
  pin
    ? {
        style: { position: "sticky" as const, left: pin.left },
        "data-pinned": pin.last ? "last" : "",
      }
    : {};

const frozenKey = (docId: string) => `grafito.table-frozen:${docId}`;
function readFrozen(docId: string): string[] | null {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(frozenKey(docId)) ?? "null");
    return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === "string") : null;
  } catch {
    return null;
  }
}
function keepFrozen(docId: string, ids: string[]): void {
  try {
    localStorage.setItem(frozenKey(docId), JSON.stringify(ids));
  } catch {
    // Without storage it lasts while the table is open.
  }
}

const plain = (text: string) => {
  const lower = text.toLowerCase();
  // Most cells have none, and there can be hundreds of thousands.
  return /[^ -~]/.test(lower) ? lower.normalize("NFD").replace(/\p{M}/gu, "") : lower;
};

/** Where the editor goes after saving a cell. */
type Move = "down" | "right" | "left";

/** The keyboard goes past what is not written: a box is ticked and a formula is calculated. */
const isWritten = (field: TableField) =>
  field.type !== "checkbox" && field.type !== "formula" && field.type !== "file";

/** What an empty cell of references says. */
const REF_EMPTY: Record<RefType, string> = {
  relation: "Relacionar…",
  user: "Elegir usuario…",
  event: "Elegir evento…",
};

export function TableView({
  docId,
  title,
  shareId,
  canEdit: mayEdit,
  canPrint = false,
  onOpenNote,
}: {
  docId: string;
  title: string;
  shareId?: string;
  canEdit: boolean;
  canPrint?: boolean;
  onOpenNote?: (id: string) => void;
}) {
  const where = { docId, ...(shareId ? { shareId } : {}) };
  const [fields, setFields] = useState<TableField[]>([]);
  const [rows, setRows] = useState<TableRow[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [canRevoke, setCanRevoke] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [refs, setRefs] = useState<CellLabels>({ labels: {}, events: {} });
  const [names, setNames] = useState<Record<string, string>>({});
  const [form, setForm] = useState<TableForm | null>(null);
  const [layout, setLayout] = useState<TableLayout>({
    mode: "grid",
    kanbanFieldId: null,
    calendarFieldId: null,
    widgets: [],
    frozen: [],
  });
  /** The columns somebody who cannot change the table keeps in sight, only for them. */
  const [ownFrozen, setOwnFrozen] = useState<string[] | null>(() => readFrozen(docId));
  const [formOpen, setFormOpen] = useState(false);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const sinceRef = useRef(0);
  const unsaved = useRef(new Map<string, Map<string, { value: CellValue }>>());
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ fieldId: string; dir: 1 | -1 } | null>(null);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [marked, setPicked] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{ rowId: string; fieldId: string } | null>(null);
  const [fieldMenu, setFieldMenu] = useState<string | null>(null);
  /** The width of the column being dragged, until it is saved. */
  const [pdf, setPdf] = useState<false | "all" | "picked">(false);
  // On paper goes what is chosen: charts, columns and the rows the filters leave.
  usePrinter(canPrint ? docId : "", canPrint && loaded ? () => setPdf("all") : null);
  const [moving, setMoving] = useState<{
    id: string;
    to: Place | null;
    x: number;
    y: number;
  } | null>(null);
  const dragged = useRef(false);
  const [resizing, setResizing] = useState<{ id: string; width: number } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<
    null | { kind: "rows" } | { kind: "field"; id: string }
  >(null);
  const [busy, setBusy] = useState(false);
  const can = usePermissions();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, height: 600, width: 0 });
  const importRef = useRef<HTMLInputElement>(null);
  const areaMenu = useContextMenu();
  const [settingValue, setSettingValue] = useState(false);
  /** Picked in the menu of a row, for the rows chosen by then. */
  const [asked, setAsked] = useState<"set" | "duplicate" | "copy" | null>(null);
  /** Where a choice with Shift starts. */
  const anchor = useRef<string | null>(null);
  /** The row that another view led to: it is put in sight and lit for a moment. */
  const [target, setTarget] = useState<string | null>(null);
  const { targets, title: refTitle, open: openRef } = useTargets(shareId, docId, onOpenNote);
  const editable = canEdit && mayEdit;

  // Load initially, then poll while the tab is visible.
  useEffect(() => {
    let alive = true;
    setLoaded(false);
    void tableOpen({ data: where })
      .then((result) => {
        if (!alive) return;
        if (!result.ok) {
          setMessage(result.error);
          return;
        }
        setFields(result.fields);
        setRows(result.rows);
        setRefs({ labels: result.labels, events: result.events });
        setForm(result.form);
        if (result.layout) setLayout(result.layout);
        setCanEdit(result.canEdit);
        setCanRevoke(result.canRevoke);
        sinceRef.current = result.at;
        setLoaded(true);
      })
      .catch(() => alive && setMessage(t("No se pudo abrir la tabla.")));
    const timer = window.setInterval(() => {
      if (document.hidden || !sinceRef.current) return;
      void tableChanges({ data: { ...where, since: sinceRef.current - 2000 } })
        .then((result) => {
          if (!alive || !result.ok) return;
          sinceRef.current = result.at;
          // Nothing new, nothing to calculate again.
          setFields((current) =>
            JSON.stringify(current) === JSON.stringify(result.fields) ? current : result.fields,
          );
          if (Object.keys(result.labels).length || Object.keys(result.events).length)
            setRefs((current) => ({
              labels: { ...current.labels, ...result.labels },
              events: { ...current.events, ...result.events },
            }));
          if (result.rows.length || result.deleted.length) {
            const gone = new Set(result.deleted);
            setRows((current) => {
              const changed = new Map(result.rows.map((row) => [row.id, withUnsaved(row)]));
              const kept = current
                .filter((row) => !gone.has(row.id))
                .map((row) => changed.get(row.id) ?? row);
              const known = new Set(kept.map((row) => row.id));
              return [...kept, ...result.rows.filter((row) => !known.has(row.id))].sort(
                (a, b) => a.position - b.position,
              );
            });
          }
        })
        .catch(() => undefined);
    }, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, shareId]);

  const refTextOf = (field: TableField) => (ref: CellRef) => refText(field.id, ref, refs);
  /** Events are ordered by when they are; the rest by what they say. */
  const orderOf = (field: TableField, value: CellValue) => {
    if (field.type !== "event") return sortKey(field.type, value, labelOf, refTextOf(field));
    const starts = cellRefs(value).map((ref) => refs.events[refKey(field.id, ref)]?.start);
    return starts.find((start) => start !== undefined) ?? "";
  };
  const labelOf = (ref: VaultRef) => names[ref.id] ?? refTitle(ref);
  const formulas = useMemo(() => {
    const map = new Map<string, FormulaRun>();
    if (!fields.some((field) => field.type === "formula")) return map;
    for (const row of rows) map.set(row.id, computeFormulas(fields, row.cells));
    return map;
  }, [fields, rows]);
  const cellOf = (row: TableRow, field: TableField): CellValue =>
    field.type === "formula"
      ? (formulas.get(row.id)?.values[field.id] ?? null)
      : (row.cells[field.id] ?? null);

  const read = useMemo<Reader>(
    () => ({ cellOf, refTextOf, labelOf }),
    // What they read: formulas, texts of references and names of documents.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [formulas, refs, names, targets],
  );

  // Visible rows after search, column filters and sorting.
  const shown = useMemo(() => {
    const text = (field: TableField, value: CellValue) =>
      plain(String(sortKey(field.type, value, labelOf, refTextOf(field))));
    const needle = plain(search.trim());
    const active = Object.entries(filters).filter(([, value]) => value.trim());
    let list = rows.filter((row) => {
      if (needle && !fields.some((field) => text(field, cellOf(row, field)).includes(needle)))
        return false;
      return active.every(([fieldId, value]) => {
        const field = fields.find((item) => item.id === fieldId);
        if (!field) return true;
        const cell = cellOf(row, field);
        if (field.type === "checkbox") return (value === "sí") === Boolean(cell);
        if (field.type === "select") return chosenOptions(cell).includes(value);
        return text(field, cell).includes(plain(value.trim()));
      });
    });
    if (sort) {
      const field = fields.find((item) => item.id === sort.fieldId);
      if (field) {
        list = [...list].sort((a, b) => {
          const left = cellOf(a, field);
          const right = cellOf(b, field);
          const keyA = orderOf(field, left);
          const keyB = orderOf(field, right);
          const order = compareKeys(keyA, keyB);
          const blankA = left === null || keyA === "";
          const blankB = right === null || keyB === "";
          return blankA !== blankB ? (blankA ? 1 : -1) : order * sort.dir;
        });
      }
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, fields, search, filters, sort, targets, refs, names, formulas]);

  // Only what is seen is changed or deleted: a ticked row that a search hides does not count.
  const picked = useMemo(
    () => new Set(marked.size ? shown.flatMap((row) => (marked.has(row.id) ? [row.id] : [])) : []),
    [marked, shown],
  );

  // Virtualize rows with a small overscan to keep large tables responsive.
  const first = Math.max(0, Math.floor(scroll.top / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(
    shown.length,
    Math.ceil((scroll.top + scroll.height) / ROW_HEIGHT) + OVERSCAN,
  );
  const visible = shown.slice(first, last);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const measure = () =>
      setScroll({
        top: element.scrollTop,
        height: element.clientHeight,
        width: element.clientWidth,
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
    // The other views take the grid away: coming back, it is another element.
  }, [loaded, layout.mode]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!target || layout.mode !== "grid" || !element) return;
    const index = shown.findIndex((row) => row.id === target);
    if (index >= 0)
      element.scrollTop = Math.max(0, (index + 1.5) * ROW_HEIGHT - element.clientHeight / 2);
    // Only on arriving: what changes in the table afterwards does not move it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, layout.mode]);
  useEffect(() => {
    if (!target) return;
    const timer = window.setTimeout(() => setTarget(null), LIT_MS);
    return () => window.clearTimeout(timer);
  }, [target]);

  const pick = (id: string) => {
    anchor.current = id;
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };
  /** Ctrl and Shift choose rows wherever they are clicked, as in any list. */
  const pickWith = (event: ReactMouseEvent, id: string) => {
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey) return;
    if ((event.target as Element).closest("input:not([type=checkbox]), textarea, select")) return;
    event.preventDefault();
    event.stopPropagation();
    window.getSelection()?.removeAllRanges();
    const from = shown.findIndex((row) => row.id === anchor.current);
    if (!event.shiftKey || from < 0) return pick(id);
    const to = shown.findIndex((row) => row.id === id);
    const between = shown.slice(Math.min(from, to), Math.max(from, to) + 1);
    setPicked((current) => new Set([...current, ...between.map((row) => row.id)]));
  };

  const report = (error?: string) => setMessage(error ? t(error) : "");
  const widthOf = (field: TableField) =>
    resizing?.id === field.id ? resizing.width : (field.width ?? WIDTH[field.type]);
  const linkChanged = (field: TableField) => {
    if ((field.type !== "link" && field.type !== "file" && field.type !== "relation") || shareId)
      return;
    const owner = useVault.getState().owner;
    if (owner) void syncVault(owner);
  };

  useEffect(() => {
    const text = rows
      .map((row) =>
        fields
          .map((field) =>
            plainCell(field.type, cellOf(row, field), (ref) =>
              "kind" in ref ? labelOf(ref) : refTextOf(field)(ref),
            ),
          )
          .join(" "),
      )
      .join("\n");
    rememberTableText(docId, text);
    // cellOf, labelOf and refTextOf only read formulas, refs and names, which are listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, rows, fields, refs, names, formulas]);

  /** What is being saved stays on screen: an answer or a poll may still not know it. */
  const withUnsaved = (row: TableRow): TableRow => {
    const cells = unsaved.current.get(row.id);
    return cells?.size
      ? {
          ...row,
          cells: {
            ...row.cells,
            ...Object.fromEntries([...cells].map(([id, edit]) => [id, edit.value])),
          },
        }
      : row;
  };

  const setCell = async (row: TableRow, field: TableField, value: CellValue) => {
    const edit = { value };
    const edits = unsaved.current.get(row.id) ?? new Map<string, { value: CellValue }>();
    unsaved.current.set(row.id, edits.set(field.id, edit));
    setRows((current) =>
      current.map((item) =>
        item.id === row.id ? { ...item, cells: { ...item.cells, [field.id]: value } } : item,
      ),
    );
    const result = await tableUpdateCell({
      data: { ...where, rowId: row.id, fieldId: field.id, value },
    }).catch(() => null);
    const newest = edits.get(field.id) === edit;
    if (newest) edits.delete(field.id);
    if (!result?.ok) {
      // Only this cell goes back: others of the row may have been written meanwhile.
      if (newest)
        setRows((current) =>
          current.map((item) =>
            item.id === row.id
              ? { ...item, cells: { ...item.cells, [field.id]: row.cells[field.id] ?? null } }
              : item,
          ),
        );
      report(result?.error ?? "No se pudo guardar.");
      return;
    }
    setRows((current) =>
      current.map((item) => (item.id === row.id ? withUnsaved(result.row) : item)),
    );
    linkChanged(field);
  };

  const addRow = async () => {
    setBusy(true);
    const result = await tableAddRows({ data: { ...where, rows: [{ cells: {} }] } }).catch(
      () => null,
    );
    setBusy(false);
    if (!result?.ok) return report(result?.error ?? "No se pudo añadir la fila.");
    // The poll may have brought it first.
    setRows((current) => {
      const known = new Set(current.map((row) => row.id));
      return [...current, ...result.rows.filter((row) => !known.has(row.id))];
    });
    setSearch("");
    setFilters({});
    const created = result.rows[0];
    const firstField = fields[0];
    if (created && firstField && firstField.type !== "checkbox" && firstField.type !== "formula")
      setEditing({ rowId: created.id, fieldId: firstField.id });
    requestAnimationFrame(() =>
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight }),
    );
  };

  const saveField = async (field: TableField) => {
    setFields((current) =>
      current.some((item) => item.id === field.id)
        ? current.map((item) => (item.id === field.id ? field : item))
        : [...current, field],
    );
    const result = await tableSaveField({
      data: {
        ...where,
        field: {
          id: field.id,
          name: field.name,
          type: field.type,
          choices: field.choices,
          ...(field.multiple !== undefined ? { multiple: field.multiple } : {}),
          position: field.position,
          width: field.width ?? null,
          relatedTableId: field.relatedTableId ?? null,
          shownFieldId: field.shownFieldId ?? null,
          formula: field.formula ?? null,
        },
      },
    }).catch(() => null);
    if (!result?.ok) {
      const fresh = await tableOpen({ data: where }).catch(() => null);
      if (fresh?.ok) {
        setFields(fresh.fields);
        setRows(fresh.rows);
        sinceRef.current = fresh.at;
      }
      return report(result?.error ?? "No se pudo guardar la columna.");
    }
    // Convert existing values on the server when changing column type.
    const fresh = await tableOpen({ data: where }).catch(() => null);
    if (fresh?.ok) {
      setFields(fresh.fields);
      setRows(fresh.rows);
      setRefs({ labels: fresh.labels, events: fresh.events });
      sinceRef.current = fresh.at;
    }
    linkChanged(field);
  };

  /** A new width changes nothing else: no rows are read again. */
  const saveWidth = async (field: TableField, width: number | null) => {
    setFields((current) =>
      current.map((item) => (item.id === field.id ? { ...item, width } : item)),
    );
    const result = await tableSaveField({
      data: {
        ...where,
        field: { id: field.id, name: field.name, type: field.type, width },
      },
    }).catch(() => null);
    if (!result?.ok) report(result?.error ?? "No se pudo guardar la columna.");
  };

  /** Drag the right edge of a heading; the width is saved when the button is let go. */
  const startResize = (event: React.PointerEvent<HTMLElement>, field: TableField) => {
    event.preventDefault();
    event.stopPropagation();
    const start = event.clientX;
    const from = widthOf(field);
    let width = from;
    const move = (moved: PointerEvent) => {
      width = clampWidth(from + moved.clientX - start);
      setResizing({ id: field.id, width });
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      setResizing(null);
      if (width !== from) void saveWidth(field, width);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  /** Move a column; the others go along at once, for everybody. */
  const moveField = async (id: string, place: Place) => {
    const next = placed(fields, id, place);
    if (next === fields) return;
    setFields(next.map((field, position) => ({ ...field, position })));
    const result = await tableMoveField({ data: { ...where, fieldId: id, place } }).catch(
      () => null,
    );
    if (result?.ok) return;
    setFields(fields);
    report(result?.error ?? "No se pudo guardar la columna.");
  };
  const besides = (id: string, by: 1 | -1) => {
    const other = fields[fields.findIndex((field) => field.id === id) + by];
    return other ? () => void moveField(id, { id: other.id, after: by > 0 }) : undefined;
  };

  /**
   * Drag a heading along its row. A finger has to rest on it first: moving at once scrolls the
   * table.
   */
  const startMove = (event: React.PointerEvent<HTMLElement>, id: string) => {
    if (event.button !== 0) return;
    const touch = event.pointerType === "touch";
    const from = { x: event.clientX, y: event.clientY };
    let last = from;
    let to: Place | null = null;
    let moving = false;
    const show = () => {
      for (const head of scrollRef.current?.querySelectorAll<HTMLElement>("th[data-field]") ?? []) {
        const { left, right } = head.getBoundingClientRect();
        if (last.x < left || last.x > right) continue;
        to = { id: head.dataset.field!, after: last.x > (left + right) / 2 };
      }
      setMoving({ id, to, ...last });
    };
    const begin = () => {
      moving = true;
      show();
    };
    const held = touch ? setTimeout(begin, 350) : undefined;
    // At an edge the table goes on by itself while the column is held there.
    const edge = setInterval(() => {
      const area = scrollRef.current;
      if (!moving || !area) return;
      const { left, right } = area.getBoundingClientRect();
      const by = last.x > right - 40 ? 12 : last.x < left + 40 ? -12 : 0;
      const before = area.scrollLeft;
      if (by) area.scrollBy(by, 0);
      if (area.scrollLeft !== before) show();
    }, 30);
    const move = (at: PointerEvent) => {
      if (at.pointerId !== event.pointerId) return;
      const far = Math.hypot(at.clientX - from.x, at.clientY - from.y);
      if (!moving && touch) {
        if (far > 8) stop(false);
        return;
      }
      if (!moving && far < 6) return;
      last = { x: at.clientX, y: at.clientY };
      begin();
    };
    const stop = (kept: boolean) => {
      clearTimeout(held);
      clearInterval(edge);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("touchmove", hold);
      window.removeEventListener("contextmenu", hold, true);
      setMoving(null);
      if (!moving) return;
      // The click that ends a drag does not open the menu.
      dragged.current = true;
      setTimeout(() => (dragged.current = false));
      if (kept && to) void moveField(id, to);
    };
    const up = () => stop(true);
    const cancel = () => stop(false);
    const key = (pressed: KeyboardEvent) => {
      if (pressed.key !== "Escape") return;
      pressed.stopPropagation();
      stop(false);
    };
    /** Neither the scroll of a finger nor the menu of a long touch while a column is held. */
    const hold = (other: Event) => {
      if (moving) other.preventDefault();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
    window.addEventListener("touchmove", hold, { passive: false });
    window.addEventListener("contextmenu", hold, true);
  };

  const addField = () => {
    const position = Math.max(-1, ...fields.map((field) => field.position)) + 1;
    const field: TableField = {
      id: uuid(),
      name: t("Columna {n}", { n: fields.length + 1 }),
      type: "text",
      position,
    };
    void saveField(field);
    setFieldMenu(field.id);
  };

  const removeField = async (id: string) => {
    const field = fields.find((item) => item.id === id);
    setFields((current) => current.filter((item) => item.id !== id));
    const result = await tableDeleteField({ data: { ...where, fieldId: id } }).catch(() => null);
    if (!result?.ok) report(result?.error ?? "No se pudo borrar la columna.");
    else if (field) linkChanged(field);
  };

  /** The same value in a column of several rows. */
  const setMany = async (field: TableField, value: CellValue, ids: string[]) => {
    const chosen = new Set(ids);
    setBusy(true);
    setRows((current) =>
      current.map((row) =>
        chosen.has(row.id) ? { ...row, cells: { ...row.cells, [field.id]: value } } : row,
      ),
    );
    let error = "";
    for (let index = 0; index < ids.length && !error; index += 200) {
      const result = await tableUpdateRows({
        data: { ...where, rowIds: ids.slice(index, index + 200), fieldId: field.id, value },
      }).catch(() => null);
      if (!result?.ok) {
        error = result?.error ?? "No se pudo guardar.";
        break;
      }
      const saved = new Map(result.rows.map((row) => [row.id, withUnsaved(row)]));
      setRows((current) => current.map((row) => saved.get(row.id) ?? row));
    }
    if (error) {
      // Part of them may have been saved: what there is comes from the server.
      const fresh = await tableOpen({ data: where }).catch(() => null);
      if (fresh?.ok) setRows(fresh.rows);
    }
    setBusy(false);
    report(error);
    linkChanged(field);
  };

  /** Copies of the chosen rows, at the end. An identifier is of one row only. */
  const duplicateRows = async () => {
    const copied = fields.filter(
      (field) => field.type !== "identifier" && field.type !== "formula",
    );
    const copies = shown
      .filter((row) => picked.has(row.id))
      .map((row) => ({
        cells: Object.fromEntries(copied.map((field) => [field.id, row.cells[field.id] ?? null])),
      }));
    setBusy(true);
    const made: TableRow[] = [];
    let error = "";
    for (let index = 0; index < copies.length && !error; index += 500) {
      const result = await tableAddRows({
        data: { ...where, rows: copies.slice(index, index + 500) },
      }).catch(() => null);
      if (result?.ok) made.push(...result.rows);
      else error = result?.error ?? "No se pudo añadir la fila.";
    }
    setBusy(false);
    report(error);
    if (!made[0]) return;
    const known = new Set(made.map((row) => row.id));
    setRows((current) => [...current.filter((row) => !known.has(row.id)), ...made]);
    setPicked(known);
    setTarget(made[0].id);
    for (const field of copied) if (made.some((row) => row.cells[field.id])) linkChanged(field);
  };

  const removeRows = async () => {
    const ids = [...picked];
    setRows((current) => current.filter((row) => !picked.has(row.id)));
    setPicked(new Set());
    for (let index = 0; index < ids.length; index += 1000) {
      const result = await tableDeleteRows({
        data: { ...where, rowIds: ids.slice(index, index + 1000) },
      }).catch(() => null);
      if (!result?.ok) return report(result?.error ?? "No se pudieron borrar las filas.");
    }
    if (
      fields.some(
        (field) => field.type === "link" || field.type === "file" || field.type === "relation",
      )
    )
      linkChanged(
        fields.find(
          (field) => field.type === "link" || field.type === "file" || field.type === "relation",
        )!,
      );
  };

  const display = (field: TableField, value: CellValue) => cellText(field, value, read);

  const copyRows = () => {
    const lines = shown
      .filter((row) => picked.has(row.id))
      .map((row) =>
        fields
          .map((field) => display(field, cellOf(row, field)).replace(/[\t\r\n]+/g, " "))
          .join("\t"),
      );
    void copyText(lines.join("\n")).then((copied) => {
      if (!copied) return report("No se pudo copiar.");
      setMessage(
        lines.length === 1
          ? t("Copiada 1 fila. Se puede pegar en una hoja de cálculo.")
          : t("Copiadas {n} filas. Se pueden pegar en una hoja de cálculo.", {
              n: lines.length,
            }),
      );
    });
  };

  const exportCsv = (which: readonly TableRow[] = shown) => {
    const header = fields.map((field) => field.name);
    const body = which.map((row) =>
      fields.map((field) => {
        const value = cellOf(row, field);
        if (field.type === "checkbox") return value ? "sí" : "no";
        if (
          field.type === "number" ||
          field.type === "date" ||
          field.type === "time" ||
          field.type === "identifier"
        )
          return value === null ? "" : String(value);
        return display(field, value);
      }),
    );
    const blob = new Blob([toCsv([header, ...body])], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${title.replace(/\.tabla$/i, "") || t("Tabla")}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const importCsv = async (file: File) => {
    const lines = parseCsv(await file.text()).map((line) => line.map(csvCell));
    const [header, ...data] = lines;
    if (!header || data.length === 0) return report("El archivo no tiene filas.");
    setBusy(true);
    setMessage(
      data.length === 1 ? t("Importando 1 fila…") : t("Importando {n} filas…", { n: data.length }),
    );
    // Match columns by name; infer types when creating missing columns.
    const empty = rows.length === 0 && fields.length === 1 && fields[0]!.name === "Nombre";
    let known = [...fields];
    let position = Math.max(-1, ...known.map((field) => field.position)) + 1;
    const columnIds: string[] = [];
    for (const [index, rawName] of header.entries()) {
      const name = rawName.trim() || t("Columna {n}", { n: index + 1 });
      const values = data.map((line) => line[index] ?? "");
      let field = known.find((item) => item.name.trim().toLowerCase() === name.toLowerCase());
      if (!field && empty && index === 0) {
        field = { ...known[0]!, name, type: guessType(values) };
        await tableSaveField({
          data: { ...where, field: { id: field.id, name, type: field.type } },
        }).catch(() => null);
        known = [field];
      }
      if (!field) {
        field = { id: uuid(), name, type: guessType(values), position: position++ };
        const saved = await tableSaveField({
          data: {
            ...where,
            field: { id: field.id, name, type: field.type, position: field.position },
          },
        }).catch(() => null);
        if (!saved?.ok) {
          setBusy(false);
          return report(saved?.error ?? "No se pudo crear la columna.");
        }
        known.push(field);
      }
      columnIds.push(field.id);
    }
    for (let index = 0; index < data.length; index += 500) {
      const batch = data.slice(index, index + 500).map((line) => ({
        cells: Object.fromEntries(
          columnIds.map((fieldId, column) => [fieldId, line[column] ?? ""]),
        ),
      }));
      const result = await tableAddRows({ data: { ...where, rows: batch } }).catch(() => null);
      if (!result?.ok) {
        setBusy(false);
        return report(result?.error ?? "No se pudo importar.");
      }
    }
    const fresh = await tableOpen({ data: where }).catch(() => null);
    setBusy(false);
    if (fresh?.ok) {
      setFields(fresh.fields);
      setRows(fresh.rows);
      sinceRef.current = fresh.at;
    }
    setMessage(
      data.length === 1 ? t("Importada 1 fila.") : t("Importadas {n} filas.", { n: data.length }),
    );
  };

  const portfolioId = shareId
    ? (useSharedView.getState().tree?.documents.find((document) => document.id === docId)
        ?.portfolioId ?? null)
    : (useVault.getState().documents.find((document) => document.id === docId)?.portfolioId ??
      null);

  const attach = async (file: File): Promise<VaultRef | null> => {
    try {
      const stored = await uploadVaultFile(file, { portfolioId, ...(shareId ? { shareId } : {}) });
      const created = await tableAttach({
        data: {
          ...where,
          name: file.name,
          mime: file.type || "application/octet-stream",
          key: stored.key,
          size: stored.size,
        },
      });
      if (!created.ok) {
        report(created.error);
        return null;
      }
      setNames((current) => ({ ...current, [created.id]: created.title }));
      if (shareId) {
        const next = await fetchSharedTree(shareId, true).catch(() => null);
        if (next) useSharedView.setState((state) => ({ ...state, tree: next }));
      } else {
        const owner = useVault.getState().owner;
        if (owner) void syncVault(owner);
      }
      return { id: created.id, kind: "document" };
    } catch (error) {
      report(error instanceof Error ? error.message : "No se pudo subir.");
      return null;
    }
  };

  useEffect(() => {
    if (!asked) return;
    setAsked(null);
    if (asked === "set") setSettingValue(true);
    else if (asked === "duplicate") void duplicateRows();
    else copyRows();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);

  if (!loaded) {
    return (
      <p className="grid flex-1 place-items-center px-6 text-sm text-muted">
        {message || t("Cargando…")}
      </p>
    );
  }

  const tables = targets
    .filter((target) => target.table)
    .map((target) => ({ id: target.id, title: target.title }));

  const totalWidth =
    SELECT_WIDTH + fields.reduce((sum, field) => sum + widthOf(field), 0) + (editable ? 44 : 0);
  const allPicked = shown.length > 0 && shown.every((row) => picked.has(row.id));
  const updateLayout = (patch: Partial<TableLayout>) => {
    const next = { ...layout, ...patch };
    setLayout(next);
    // Only what changed: what another person set meanwhile in the rest stays.
    const { widgets, frozen, ...view } = next;
    if (editable)
      void tableSaveLayout({
        data: {
          ...where,
          layout: {
            ...view,
            ...(patch.widgets ? { widgets } : {}),
            ...(patch.frozen ? { frozen } : {}),
          },
        },
      })
        .then((result) => report(result.ok ? undefined : result.error))
        .catch(() => report("No se pudo guardar."));
  };
  const frozen = (editable ? null : ownFrozen) ?? layout.frozen;
  const freeze = (id: string) => {
    const next = frozen.includes(id) ? frozen.filter((one) => one !== id) : [...frozen, id];
    if (editable) return updateLayout({ frozen: next });
    setOwnFrozen(next);
    keepFrozen(docId, next);
  };
  // Each one stops beside the one before. The ones that would leave no room to scroll the
  // others go along with them, as on a phone.
  const pins = new Map<string, number>();
  let pinned = SELECT_WIDTH;
  for (const field of fields) {
    if (!frozen.includes(field.id)) continue;
    const width = widthOf(field);
    if (scroll.width && pinned + width > scroll.width * MAX_PINNED) break;
    pins.set(field.id, pinned);
    pinned += width;
  }
  const lastPin = [...pins.keys()].at(-1);
  const pinOf = (id: string): Pin | undefined => {
    const left = pins.get(id);
    return left === undefined ? undefined : { left, last: id === lastPin };
  };
  /** Of one's own, also from a table one may only read. */
  const mayMakeApp =
    can(PERMISSION.filesUpload) &&
    can(PERMISSION.notesEdit) &&
    can(PERMISSION.appsUse) &&
    fields.length > 0;
  const makeApp = async () => {
    const vault = useVault.getState();
    const place = vault.documents.find((document) => document.id === docId)?.portfolioId ?? null;
    setBusy(true);
    const made = await appFromTable({
      data: { ...where, portfolioId: shareId ? null : place },
    }).catch(() => null);
    setBusy(false);
    if (!made?.ok) return report(made?.error ?? "No se pudo crear la aplicación.");
    report();
    if (vault.owner) await syncVault(vault.owner);
    useDesktopWindows.getState().open({ kind: "document", docId: made.id });
  };
  const pickedRows = () => shown.filter((row) => picked.has(row.id));
  const openRow = (id: string) => {
    setEditing(null);
    setTarget(id);
    updateLayout({ mode: "grid" });
  };
  const settable = fields.filter(
    (field) => field.type !== "formula" && field.type !== "identifier",
  );
  const modes: { id: ViewMode; label: string; icon: typeof Table2 }[] = [
    { id: "grid", label: "Tabla", icon: Table2 },
    { id: "kanban", label: "Tablero", icon: Columns3 },
    { id: "gallery", label: "Galería", icon: LayoutGrid },
    { id: "calendar", label: "Calendario", icon: Calendar },
    { id: "dashboard", label: "Panel", icon: ChartColumn },
  ];
  // View buttons use aria-pressed so automatic context menus omit them.
  const onTableMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable='true']")) return;
    if (window.getSelection()?.toString()) return;
    // On a row that is not chosen, the menu is of that row alone.
    const rowId = target.closest<HTMLElement>("[data-row]")?.dataset.row;
    const chosen = rowId ? (picked.has(rowId) ? picked.size : 1) : 0;
    if (rowId && !picked.has(rowId)) {
      anchor.current = rowId;
      setPicked(new Set([rowId]));
    }
    // The rows chosen just now are known to what these call once it is drawn again.
    const later = (what: "set" | "duplicate" | "copy") => () => setAsked(what);
    areaMenu.open(event, [
      ...(rowId && layout.mode !== "grid"
        ? [{ label: t("Ver en la tabla"), onClick: () => openRow(rowId) }]
        : []),
      ...(rowId && editable && settable.length
        ? [{ label: t("Cambiar un valor"), onClick: later("set") }]
        : []),
      ...(rowId && editable ? [{ label: t("Duplicar"), onClick: later("duplicate") }] : []),
      ...(rowId ? [{ label: t("Copiar"), onClick: later("copy") }] : []),
      ...(rowId && chosen === 1
        ? [{ label: t("Historial"), onClick: () => setHistoryId(rowId) }]
        : []),
      ...(rowId && editable
        ? [
            {
              label: chosen === 1 ? t("Borrar 1 fila") : t("Borrar {n} filas", { n: chosen }),
              danger: true,
              onClick: () => setConfirmDelete({ kind: "rows" as const }),
            },
          ]
        : []),
      ...(Object.values(filters).some((value) => value.trim())
        ? [{ label: t("Quitar filtros"), onClick: () => setFilters({}) }]
        : []),
      ...(!rowId && editable && picked.size > 0
        ? [
            {
              label:
                picked.size === 1 ? t("Borrar 1 fila") : t("Borrar {n} filas", { n: picked.size }),
              danger: true,
              onClick: () => setConfirmDelete({ kind: "rows" as const }),
            },
          ]
        : []),
      ...(editable
        ? [{ label: t("Importar CSV"), onClick: () => importRef.current?.click() }]
        : []),
      { label: t("Exportar CSV"), onClick: () => exportCsv() },
      ...(fields.length ? [{ label: t("Exportar PDF"), onClick: () => setPdf("all") }] : []),
      { label: t("Formulario"), onClick: () => setFormOpen(true) },
      ...(mayMakeApp ? [{ label: t("Crear una aplicación"), onClick: () => void makeApp() }] : []),
      ...(editable
        ? [
            { label: t("Nueva fila"), onClick: () => void addRow() },
            { label: t("Nueva columna"), onClick: addField },
          ]
        : []),
    ]);
  };

  return (
    <div
      data-ui="table-view"
      className="flex min-h-0 flex-1 flex-col"
      onContextMenu={onTableMenu}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !picked.size || editing || event.defaultPrevented) return;
        if (!event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault();
        setPicked(new Set());
      }}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 sm:px-4">
        <div className="flex h-9 items-center rounded-md border border-line p-0.5">
          {modes.map((item) => {
            const Icon = item.icon;
            const active = layout.mode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={t(item.label)}
                aria-pressed={active}
                onClick={() => updateLayout({ mode: item.id })}
                className={`inline-flex h-8 items-center gap-1 rounded px-2 text-xs ${active ? "bg-accent text-accent-fg" : "text-muted hover:text-fg"}`}
              >
                <Icon className="size-3.5" />
                <span className="hidden lg:inline">{t(item.label)}</span>
              </button>
            );
          })}
        </div>
        <SearchField
          value={search}
          onChange={setSearch}
          placeholder={t("Buscar en la tabla")}
          className="h-9 min-w-40 flex-1 sm:max-w-xs"
        />
        <span className="text-xs text-faint">{t(...rowsText(shown.length, rows.length))}</span>
        {Object.values(filters).some((value) => value.trim()) ? (
          <button
            type="button"
            onClick={() => setFilters({})}
            className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs text-accent hover:bg-elevated"
          >
            <X className="size-3.5" />
            {t("Quitar filtros")}
          </button>
        ) : null}
        {picked.size > 0 ? (
          <SelectionBar
            count={picked.size}
            busy={busy}
            onSet={editable && settable.length ? () => setSettingValue(true) : undefined}
            onDuplicate={editable ? () => void duplicateRows() : undefined}
            onDelete={editable ? () => setConfirmDelete({ kind: "rows" }) : undefined}
            onCopy={copyRows}
            onCsv={() => exportCsv(pickedRows())}
            onPaper={canPrint && fields.length ? () => setPdf("picked") : undefined}
            onClear={() => setPicked(new Set())}
          />
        ) : null}
        <span
          className={`ml-auto flex flex-wrap items-center gap-1.5 ${picked.size > 0 ? "hidden" : ""}`}
        >
          {editable ? (
            <>
              <ToolButton
                icon={<Upload className="size-4" />}
                label={t("Importar CSV")}
                onClick={() => importRef.current?.click()}
                disabled={busy}
              />
              <input
                ref={importRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void importCsv(file);
                }}
              />
            </>
          ) : null}
          <ToolButton
            icon={<Download className="size-4" />}
            label={t("Exportar CSV")}
            onClick={() => exportCsv()}
          />
          <ToolButton
            icon={<ClipboardList className="size-4" />}
            label={t("Formulario")}
            onClick={() => setFormOpen(true)}
          />
          {mayMakeApp ? (
            <ToolButton
              icon={<LayoutDashboard className="size-4" />}
              label={t("Crear una aplicación")}
              onClick={() => void makeApp()}
              disabled={busy}
            />
          ) : null}
          {editable ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void addRow()}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-accent px-3 text-sm font-medium text-accent-fg disabled:opacity-50"
            >
              <Plus className="size-4" />
              {t("Nueva fila")}
            </button>
          ) : null}
        </span>
        {message ? <p className="w-full text-xs text-muted">{message}</p> : null}
      </div>

      {layout.mode === "grid" ? (
        <div
          ref={scrollRef}
          className="relative min-h-0 flex-1 overflow-auto"
          onScroll={(event) =>
            setScroll({
              top: event.currentTarget.scrollTop,
              height: event.currentTarget.clientHeight,
              width: event.currentTarget.clientWidth,
            })
          }
        >
          <table
            className="border-separate border-spacing-0 text-sm"
            style={{ width: totalWidth, tableLayout: "fixed" }}
          >
            <colgroup>
              <col style={{ width: SELECT_WIDTH }} />
              {fields.map((field) => (
                <col key={field.id} style={{ width: widthOf(field) }} />
              ))}
              {editable ? <col style={{ width: 44 }} /> : null}
            </colgroup>
            <thead className="sticky top-0 z-10 bg-surface">
              <tr>
                <th
                  {...pinProps(pins.size ? { left: 0, last: false } : undefined)}
                  className={`h-9 border-b border-line px-2 ${pins.size ? PINNED : ""}`}
                >
                  <input
                    type="checkbox"
                    aria-label={t("Elegir todas")}
                    checked={allPicked}
                    ref={(box) => {
                      if (box) box.indeterminate = picked.size > 0 && !allPicked;
                    }}
                    onChange={() =>
                      setPicked(allPicked ? new Set() : new Set(shown.map((row) => row.id)))
                    }
                  />
                </th>
                {fields.map((field) => {
                  const Icon = TYPE_ICON[field.type];
                  const sorted = sort?.fieldId === field.id ? sort.dir : 0;
                  return (
                    <th
                      key={field.id}
                      data-field={field.id}
                      {...pinProps(pinOf(field.id))}
                      className={`relative h-9 border-b border-l border-line p-0 text-left font-medium ${pins.has(field.id) ? PINNED : ""} ${moving?.id === field.id ? "opacity-50" : ""}`}
                    >
                      {moving?.to?.id === field.id && moving.id !== field.id ? (
                        <span
                          aria-hidden
                          className={`pointer-events-none absolute inset-y-0 z-20 w-1 bg-accent ${moving.to.after ? "right-0" : "left-0"}`}
                        />
                      ) : null}
                      <button
                        type="button"
                        onPointerDown={editable ? (event) => startMove(event, field.id) : undefined}
                        onKeyDown={(event) => {
                          const by =
                            event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
                          if (!editable || !event.altKey || !by) return;
                          event.preventDefault();
                          besides(field.id, by)?.();
                        }}
                        aria-keyshortcuts={editable ? "Alt+ArrowLeft Alt+ArrowRight" : undefined}
                        title={
                          editable
                            ? t("Mantén pulsado y arrastra para mover la columna (o Alt+← y Alt+→)")
                            : undefined
                        }
                        onClick={() => {
                          if (!dragged.current)
                            setFieldMenu(fieldMenu === field.id ? null : field.id);
                        }}
                        className={`flex h-9 w-full items-center gap-1.5 px-2 text-left text-xs text-muted select-none hover:bg-elevated hover:text-fg ${moving ? "cursor-grabbing" : editable ? "cursor-grab" : ""}`}
                      >
                        <Icon className="size-3.5 shrink-0 text-faint" />
                        <span className="min-w-0 flex-1 truncate">{field.name}</span>
                        {frozen.includes(field.id) ? (
                          <Pin className="size-3 shrink-0 text-accent" />
                        ) : null}
                        {filters[field.id]?.trim() ? (
                          <Search className="size-3 shrink-0 text-accent" />
                        ) : null}
                        {sorted === 1 ? (
                          <ArrowUp className="size-3 shrink-0 text-accent" />
                        ) : sorted === -1 ? (
                          <ArrowDown className="size-3 shrink-0 text-accent" />
                        ) : null}
                      </button>
                      {editable ? (
                        <span
                          role="separator"
                          aria-orientation="vertical"
                          aria-label={t("Ancho de «{0}»", { 0: field.name })}
                          aria-valuenow={widthOf(field)}
                          aria-valuemin={MIN_WIDTH}
                          aria-valuemax={MAX_WIDTH}
                          tabIndex={0}
                          title={t(
                            "Arrastra para cambiar el ancho; doble clic lo devuelve al de siempre",
                          )}
                          data-ui="column-resize"
                          onPointerDown={(event) => startResize(event, field)}
                          onDoubleClick={() => void saveWidth(field, null)}
                          onKeyDown={(event) => {
                            const step = event.shiftKey ? 50 : 10;
                            const delta =
                              event.key === "ArrowRight"
                                ? step
                                : event.key === "ArrowLeft"
                                  ? -step
                                  : 0;
                            if (!delta) return;
                            event.preventDefault();
                            void saveWidth(field, clampWidth(widthOf(field) + delta));
                          }}
                          className="absolute top-0 -right-1 z-20 h-full w-2 cursor-col-resize touch-none hover:bg-accent/40 focus-visible:bg-accent/60 focus-visible:outline-none"
                        />
                      ) : null}
                      {fieldMenu === field.id ? (
                        <FieldMenu
                          field={field}
                          tables={tables}
                          where={where}
                          editable={editable}
                          filter={filters[field.id] ?? ""}
                          frozen={frozen.includes(field.id)}
                          onFreeze={() => freeze(field.id)}
                          sort={sorted}
                          onSort={(dir) => setSort(dir ? { fieldId: field.id, dir } : null)}
                          onFilter={(value) =>
                            setFilters((current) => ({ ...current, [field.id]: value }))
                          }
                          onSave={(next) => void saveField(next)}
                          onDelete={() => setConfirmDelete({ kind: "field", id: field.id })}
                          onClose={() => setFieldMenu(null)}
                        />
                      ) : null}
                    </th>
                  );
                })}
                {editable ? (
                  <th className="h-9 border-b border-l border-line p-0">
                    <button
                      type="button"
                      aria-label={t("Nueva columna")}
                      title={t("Nueva columna")}
                      onClick={addField}
                      className="grid h-9 w-full place-items-center text-muted hover:bg-elevated hover:text-fg"
                    >
                      <Plus className="size-4" />
                    </button>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {first > 0 ? (
                <tr aria-hidden style={{ height: first * ROW_HEIGHT }}>
                  <td colSpan={fields.length + 2} />
                </tr>
              ) : null}
              {visible.map((row) => (
                <tr
                  key={row.id}
                  data-row={row.id}
                  data-lit={target === row.id || undefined}
                  aria-selected={picked.has(row.id)}
                  onClickCapture={(event) => pickWith(event, row.id)}
                  onMouseDown={(event) => {
                    // Shift would mark the text between the two clicks.
                    if (event.shiftKey) event.preventDefault();
                  }}
                  className={`group transition-colors duration-700 ${target === row.id ? "bg-accent/30" : picked.has(row.id) ? "bg-accent/15" : "hover:bg-elevated/60"}`}
                  style={{ height: ROW_HEIGHT }}
                >
                  <td
                    {...pinProps(pins.size ? { left: 0, last: false } : undefined)}
                    className={`border-b border-line px-1 text-center ${pins.size ? PINNED : ""}`}
                  >
                    <span className="inline-flex items-center justify-center gap-0.5">
                      <input
                        type="checkbox"
                        aria-label={t("Elegir fila")}
                        title={t("Con Mayús, todas las que hay hasta esta")}
                        checked={picked.has(row.id)}
                        onChange={() => pick(row.id)}
                      />
                      <button
                        type="button"
                        aria-label={t("Historial")}
                        title={t("Historial")}
                        onClick={() => setHistoryId(row.id)}
                        className="grid size-6 place-items-center rounded text-faint hover:bg-elevated hover:text-fg"
                      >
                        <History className="size-3.5" />
                      </button>
                    </span>
                  </td>
                  {fields.map((field) => (
                    <Cell
                      key={field.id}
                      field={field}
                      pin={pinOf(field.id)}
                      value={cellOf(row, field)}
                      text={display(field, cellOf(row, field))}
                      hint={
                        field.type === "formula"
                          ? formulas.get(row.id)?.errors[field.id]
                          : undefined
                      }
                      editable={editable && field.type !== "formula"}
                      editing={editing?.rowId === row.id && editing.fieldId === field.id}
                      targets={targets}
                      refTitle={labelOf}
                      refTextOf={refTextOf(field)}
                      eventOf={(ref) => refs.events[refKey(field.id, ref)]}
                      onFound={(choices) =>
                        setRefs((current) => withChoices(current, field.id, choices))
                      }
                      onAttach={attach}
                      where={where}
                      onOpenRef={openRef}
                      onEdit={() => setEditing({ rowId: row.id, fieldId: field.id })}
                      onCommit={(value, move) => {
                        setEditing(null);
                        const current = row.cells[field.id] ?? null;
                        if (JSON.stringify(current) !== JSON.stringify(value))
                          void setCell(row, field, value);
                        if (!move) return;
                        // Enter moves to the next row; Tab to the next column, and Shift+Tab back.
                        const index = shown.findIndex((item) => item.id === row.id);
                        const written = fields.filter(isWritten);
                        const at = written.indexOf(field);
                        const next =
                          move === "down"
                            ? { row: shown[index + 1], field }
                            : move === "right"
                              ? at + 1 < written.length
                                ? { row, field: written[at + 1] }
                                : { row: shown[index + 1], field: written[0] }
                              : at > 0
                                ? { row, field: written[at - 1] }
                                : { row: shown[index - 1], field: written.at(-1) };
                        if (next.row && next.field)
                          setEditing({ rowId: next.row.id, fieldId: next.field.id });
                      }}
                      onCancel={() => setEditing(null)}
                    />
                  ))}
                  {editable ? <td className="border-b border-l border-line" /> : null}
                </tr>
              ))}
              {last < shown.length ? (
                <tr aria-hidden style={{ height: (shown.length - last) * ROW_HEIGHT }}>
                  <td colSpan={fields.length + 2} />
                </tr>
              ) : null}
            </tbody>
          </table>
          {rows.length > 0 && shown.length === 0 ? (
            <p className="px-4 py-8 text-sm text-muted">
              {t("Ninguna fila coincide con la búsqueda o los filtros.")}
            </p>
          ) : null}
          {rows.length === 0 ? (
            <p className="px-4 py-8 text-sm text-muted">
              {editable && fields.length === 0
                ? t("Esta tabla no tiene columnas. Pulsa + para añadir la primera.")
                : editable
                  ? t("La tabla está vacía. Añade una fila o importa un CSV.")
                  : t("La tabla está vacía.")}
            </p>
          ) : null}
        </div>
      ) : layout.mode === "dashboard" ? (
        <Contained>
          <Suspense fallback={<p className="p-4 text-sm text-muted">{t("Cargando…")}</p>}>
            <TableDashboard
              widgets={layout.widgets}
              fields={fields}
              rows={shown}
              filtered={shown.length !== rows.length}
              read={read}
              editable={editable}
              onPdf={() => setPdf("all")}
              onChange={(widgets) => updateLayout({ widgets })}
            />
          </Suspense>
        </Contained>
      ) : (
        <TableBoards
          mode={layout.mode}
          fields={fields}
          rows={shown}
          kanbanFieldId={layout.kanbanFieldId}
          calendarFieldId={layout.calendarFieldId}
          editable={editable}
          textOf={(row, field) => display(field, cellOf(row, field))}
          onKanbanField={(id) => updateLayout({ kanbanFieldId: id })}
          onCalendarField={(id) => updateLayout({ calendarFieldId: id })}
          onMove={(row, field, value) =>
            // One of the chosen ones takes the others along.
            void (picked.has(row.id) && picked.size > 1
              ? setMany(field, value, [...picked])
              : setCell(row, field, value))
          }
          picked={picked}
          onPick={(event, row) => pickWith(event, row.id)}
          onOpen={(row) => openRow(row.id)}
        />
      )}

      {pdf ? (
        <Contained onFail={() => setPdf(false)}>
          <Suspense fallback={null}>
            <TablePdf
              title={title.replace(/\.tabla$/i, "")}
              fields={fields}
              rows={pdf === "picked" ? pickedRows() : shown}
              total={rows.length}
              widgets={layout.widgets}
              read={read}
              textOf={(row, field) => display(field, cellOf(row, field))}
              onClose={() => setPdf(false)}
            />
          </Suspense>
        </Contained>
      ) : null}
      {settingValue && picked.size ? (
        <SetValueDialog
          fields={settable}
          count={picked.size}
          cell={(field, value, onChange) => (
            <SetCell
              field={field}
              value={value}
              text={display(field, value)}
              editable
              targets={targets}
              refTitle={labelOf}
              refTextOf={refTextOf(field)}
              eventOf={() => undefined}
              onFound={(choices) => setRefs((current) => withChoices(current, field.id, choices))}
              onAttach={attach}
              where={where}
              onOpenRef={() => undefined}
              onChange={onChange}
            />
          )}
          onSave={(field, value) => {
            setSettingValue(false);
            void setMany(field, value, [...picked]);
          }}
          onClose={() => setSettingValue(false)}
        />
      ) : null}
      {confirmDelete ? (
        <Modal
          title={
            confirmDelete.kind === "rows"
              ? picked.size === 1
                ? t("Borrar 1 fila")
                : t("Borrar {n} filas", { n: picked.size })
              : t("Borrar la columna")
          }
          onClose={() => setConfirmDelete(null)}
        >
          <p className="text-sm text-muted">
            {confirmDelete.kind === "rows"
              ? t("Las filas elegidas se borrarán. No se puede deshacer.")
              : t("«{0}» y sus valores en todas las filas se borrarán. No se puede deshacer.", {
                  0:
                    fields.find(
                      (field) => confirmDelete.kind === "field" && field.id === confirmDelete.id,
                    )?.name ?? "",
                })}
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmDelete(null)}
              className="h-11 rounded-md px-3 text-sm text-muted hover:bg-elevated"
            >
              {t("Cancelar")}
            </button>
            <button
              type="button"
              autoFocus
              onClick={() => {
                const target = confirmDelete;
                setConfirmDelete(null);
                setFieldMenu(null);
                if (target.kind === "rows") void removeRows();
                else void removeField(target.id);
              }}
              className="h-11 rounded-md bg-danger px-4 text-sm font-medium text-accent-fg"
            >
              {t("Borrar")}
            </button>
          </div>
        </Modal>
      ) : null}
      {moving ? (
        <div
          data-ui="column-held"
          aria-hidden
          style={{ left: moving.x + 10, top: moving.y + 10 }}
          className="pointer-events-none fixed z-50 max-w-60 truncate rounded-md border border-accent bg-surface px-2 py-1 text-xs text-fg shadow-lg"
        >
          {fields.find((field) => field.id === moving.id)?.name}
        </div>
      ) : null}
      {formOpen ? (
        <FormDialog
          title={title}
          fields={fields}
          form={form}
          where={where}
          editable={editable}
          canRevoke={canRevoke}
          onClose={() => setFormOpen(false)}
          onSaved={(next) => setForm(next)}
          onAdded={(created) => {
            setRows((current) => [...current, ...created]);
            if (!fields.some((field) => isRefType(field.type))) return;
            void tableOpen({ data: where })
              .then((fresh) => {
                if (fresh.ok) setRefs({ labels: fresh.labels, events: fresh.events });
              })
              .catch(() => undefined);
          }}
        />
      ) : null}
      {historyId ? (
        <RowHistoryDialog where={where} rowId={historyId} onClose={() => setHistoryId(null)} />
      ) : null}
      {areaMenu.element}
    </div>
  );
}

function ToolButton({
  icon,
  label,
  onClick,
  disabled,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line px-3 text-sm text-fg hover:bg-elevated disabled:opacity-50"
    >
      {icon}
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}

/** Column menu supports sorting, filtering and authorized schema changes or deletion. */
function FieldMenu({
  field,
  tables,
  where,
  editable,
  filter,
  frozen,
  onFreeze,
  sort,
  onSort,
  onFilter,
  onSave,
  onDelete,
  onClose,
}: {
  field: TableField;
  tables: { id: string; title: string }[];
  where: { docId: string; shareId?: string };
  editable: boolean;
  filter: string;
  frozen: boolean;
  onFreeze: () => void;
  sort: 0 | 1 | -1;
  onSort: (dir: 0 | 1 | -1) => void;
  onFilter: (value: string) => void;
  onSave: (field: TableField) => void;
  /** Move it one place; missing at that end of the table. */
  onDelete: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(field.name);
  const [choices, setChoices] = useState((field.choices ?? []).join(", "));
  const [formula, setFormula] = useState(field.formula ?? "");
  const allowed = usePermissions();
  const types = FIELD_TYPES.filter(
    (type) => type !== "event" || type === field.type || allowed(PERMISSION.calendarUse),
  );
  const [columns, setColumns] = useState<{ id: string; name: string }[]>([]);
  const related = field.type === "relation" ? field.relatedTableId : null;
  const { docId, shareId } = where;
  useEffect(() => {
    setColumns([]);
    if (!related || !editable) return;
    let alive = true;
    void tableShownColumns({
      data: { docId, ...(shareId ? { shareId } : {}), tableId: related },
    })
      .then((list) => alive && setColumns(list))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [docId, shareId, related, editable]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (event: MouseEvent) => {
      const { target } = event;
      // The heading itself opens and closes it.
      if (target instanceof Element && target.closest(`[data-field="${field.id}"]`)) return;
      // Options render outside the menu to avoid table clipping; clicks there still count as inside.
      if (target instanceof Element && target.closest("[data-ui=popover]")) return;
      const active = document.activeElement;
      if (active instanceof HTMLSelectElement && ref.current?.contains(active)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose, field.id]);
  const commitName = () => {
    if (name.trim() && name.trim() !== field.name) onSave({ ...field, name: name.trim() });
  };
  const commitChoices = () => {
    const list = choices
      .split(",")
      .map((choice) => choice.trim())
      .filter(Boolean);
    if (list.join(",") !== (field.choices ?? []).join(",")) onSave({ ...field, choices: list });
  };
  return (
    <CellPanel panel={ref} className="w-64 space-y-3 p-3 text-left text-sm font-normal">
      {editable ? (
        <>
          <label className="block">
            <span className="text-xs text-faint">{t("Nombre")}</span>
            <input
              autoFocus
              value={name}
              maxLength={120}
              onChange={(event) => setName(event.target.value)}
              onBlur={commitName}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  commitName();
                  onClose();
                }
              }}
              className="mt-1 h-9 w-full rounded-md border border-line bg-inset px-2 outline-none"
            />
          </label>
          <label className="block">
            <span className="text-xs text-faint">{t("Tipo")}</span>
            <PickList
              value={field.type}
              options={types.map((type) => ({ value: type, label: t(TYPE_LABEL[type]) }))}
              onChange={(type) =>
                onSave({ ...field, name: name.trim() || field.name, type: type as FieldType })
              }
              className="mt-1 flex h-9 w-full items-center rounded-md border border-line bg-inset px-2 text-left"
            />
          </label>
          {field.type === "select" ? (
            <label className="block">
              <span className="text-xs text-faint">{t("Opciones, separadas por comas")}</span>
              <input
                value={choices}
                onChange={(event) => setChoices(event.target.value)}
                onBlur={commitChoices}
                onKeyDown={(event) => event.key === "Enter" && commitChoices()}
                className="mt-1 h-9 w-full rounded-md border border-line bg-inset px-2 outline-none"
              />
            </label>
          ) : null}
          {allowsMultiple(field.type) ? (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                data-ui="field-multiple"
                checked={isMultiple(field)}
                onChange={(event) =>
                  onSave({
                    ...field,
                    name: name.trim() || field.name,
                    multiple: event.target.checked,
                  })
                }
              />
              {t("Varios valores por celda")}
            </label>
          ) : null}
          {field.type === "relation" ? (
            <label className="block">
              <span className="text-xs text-faint">{t("Tabla relacionada")}</span>
              <PickList
                value={field.relatedTableId ?? ""}
                options={[
                  { value: "", label: t("Elige una tabla") },
                  ...tables.map((table) => ({ value: table.id, label: table.title })),
                ]}
                onChange={(tableId) =>
                  onSave({
                    ...field,
                    name: name.trim() || field.name,
                    relatedTableId: tableId || null,
                    shownFieldId: null,
                  })
                }
                className="mt-1 flex h-9 w-full items-center rounded-md border border-line bg-inset px-2 text-left"
              />
            </label>
          ) : null}
          {columns.length ? (
            <label className="block">
              <span className="text-xs text-faint">{t("Columna que se muestra")}</span>
              <PickList
                value={
                  columns.some((column) => column.id === field.shownFieldId)
                    ? (field.shownFieldId ?? "")
                    : ""
                }
                options={[
                  { value: "", label: t("La primera de texto") },
                  ...columns.map((column) => ({ value: column.id, label: column.name })),
                ]}
                onChange={(shownFieldId) =>
                  onSave({
                    ...field,
                    name: name.trim() || field.name,
                    shownFieldId: shownFieldId || null,
                  })
                }
                className="mt-1 flex h-9 w-full items-center rounded-md border border-line bg-inset px-2 text-left"
              />
            </label>
          ) : null}
          {field.type === "formula" ? (
            <label className="block">
              <span className="text-xs text-faint">{t("Fórmula")}</span>
              <textarea
                value={formula}
                rows={3}
                maxLength={500}
                spellCheck={false}
                onChange={(event) => setFormula(event.target.value)}
                onBlur={() => {
                  if (formula.trim() !== (field.formula ?? ""))
                    onSave({ ...field, name: name.trim() || field.name, formula: formula.trim() });
                }}
                className="mt-1 w-full rounded-md border border-line bg-inset px-2 py-1.5 font-mono text-xs outline-none"
              />
              <span className="mt-1 block text-xs text-faint">
                {t(
                  "Cita una columna entre llaves. También: si, redondear, hoy, dias, vacio, largo y contiene.",
                )}
              </span>
            </label>
          ) : null}
        </>
      ) : null}
      <div className="flex gap-1">
        <button
          type="button"
          onClick={() => onSort(sort === 1 ? 0 : 1)}
          className={`inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-md border px-2 text-xs ${sort === 1 ? "border-accent text-accent" : "border-line text-muted hover:text-fg"}`}
        >
          <ArrowUp className="size-3.5" />
          {t("Ascendente")}
        </button>
        <button
          type="button"
          onClick={() => onSort(sort === -1 ? 0 : -1)}
          className={`inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-md border px-2 text-xs ${sort === -1 ? "border-accent text-accent" : "border-line text-muted hover:text-fg"}`}
        >
          <ArrowDown className="size-3.5" />
          {t("Descendente")}
        </button>
      </div>
      <button
        type="button"
        aria-pressed={frozen}
        title={t("Se queda a la vista mientras te desplazas por las demás")}
        onClick={onFreeze}
        className={`inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md border px-2 text-xs ${frozen ? "border-accent text-accent" : "border-line text-muted hover:text-fg"}`}
      >
        {frozen ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
        {frozen ? t("Dejar de fijar la columna") : t("Fijar la columna")}
      </button>
      <label className="block">
        <span className="text-xs text-faint">{t("Filtrar")}</span>
        {field.type === "checkbox" ? (
          <PickList
            value={filter}
            options={[
              { value: "", label: t("Todas") },
              { value: "sí", label: t("Marcadas") },
              { value: "no", label: t("Sin marcar") },
            ]}
            onChange={onFilter}
            className="mt-1 flex h-9 w-full items-center rounded-md border border-line bg-inset px-2 text-left"
          />
        ) : field.type === "select" ? (
          <PickList
            value={filter}
            options={[
              { value: "", label: t("Todas") },
              ...(field.choices ?? []).map((choice) => ({ value: choice, label: choice })),
            ]}
            onChange={onFilter}
            className="mt-1 flex h-9 w-full items-center rounded-md border border-line bg-inset px-2 text-left"
          />
        ) : (
          <input
            value={filter}
            onChange={(event) => onFilter(event.target.value)}
            placeholder={t("Contiene…")}
            className="mt-1 h-9 w-full rounded-md border border-line bg-inset px-2 outline-none"
          />
        )}
      </label>
      {editable ? (
        <button
          type="button"
          onClick={onDelete}
          className="inline-flex h-8 items-center gap-1.5 text-xs text-danger"
        >
          <Trash2 className="size-3.5" />
          {t("Borrar la columna")}
        </button>
      ) : null}
    </CellPanel>
  );
}

/** Cell display and permission-controlled editing according to its type. */
/** A cell on its own, which opens its editor when clicked, for a value that is not in a row yet. */
function SetCell({
  onChange,
  ...cell
}: Omit<ComponentProps<typeof Cell>, "editing" | "onEdit" | "onCommit" | "onCancel"> & {
  onChange: (value: CellValue) => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <Cell
      {...cell}
      editing={editing}
      onEdit={() => setEditing(true)}
      onCommit={(value) => {
        setEditing(false);
        onChange(value);
      }}
      onCancel={() => setEditing(false)}
    />
  );
}

function Cell({
  field,
  pin,
  value,
  text,
  hint,
  editable,
  editing,
  targets,
  refTitle,
  refTextOf,
  eventOf,
  onFound,
  onAttach,
  where,
  onOpenRef,
  onEdit,
  onCommit,
  onCancel,
}: {
  field: TableField;
  /** Where it stops, when its column is one that stays in sight. */
  pin?: Pin;
  value: CellValue;
  text: string;
  hint?: string;
  editable: boolean;
  editing: boolean;
  targets: Target[];
  refTitle: (ref: VaultRef) => string;
  refTextOf: (ref: CellRef) => string;
  eventOf: (ref: CellRef) => EventWhen | undefined;
  onFound: (choices: RefChoice[]) => void;
  onAttach: (file: File) => Promise<VaultRef | null>;
  where: { docId: string; shareId?: string };
  onOpenRef: (ref: VaultRef) => void;
  onEdit: () => void;
  onCommit: (value: CellValue, move?: Move) => void;
  onCancel: () => void;
}) {
  const base = `border-b border-l border-line px-2 ${pin ? PINNED : ""}`;
  const held = pinProps(pin);
  if (field.type === "formula") {
    return (
      <td {...held} title={hint || field.formula || text} className={`${base} truncate text-muted`}>
        {hint && !text ? <span className="text-xs text-danger">!</span> : text}
      </td>
    );
  }
  if (field.type === "checkbox") {
    return (
      <td {...held} className={`${base} text-center`}>
        <input
          type="checkbox"
          aria-label={field.name}
          checked={Boolean(value)}
          disabled={!editable}
          onChange={() => onCommit(value ? null : true)}
        />
      </td>
    );
  }
  if (field.type === "file") {
    const refs = Array.isArray(value) ? (value as unknown[]).filter(isVaultRef) : [];
    return (
      <td {...held} className={`${base} relative`}>
        <div className="flex h-9 items-center gap-1 overflow-hidden">
          {refs.map((ref) => (
            <button
              key={ref.id}
              type="button"
              onClick={() => onOpenRef(ref)}
              className="inline-flex h-6 max-w-36 shrink-0 items-center gap-1 rounded-full border border-line px-2 text-xs hover:border-accent"
            >
              <Paperclip className="size-3 shrink-0 text-faint" />
              <span className="truncate">{refTitle(ref)}</span>
            </button>
          ))}
          {editable ? (
            <label className="inline-flex h-6 cursor-pointer items-center rounded-full px-1.5 text-xs text-faint hover:text-fg">
              {t("Adjuntar…")}
              <input
                type="file"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (!file) return;
                  void onAttach(file).then((ref) => {
                    if (ref) onCommit([...refs, ref].slice(0, 50));
                  });
                }}
              />
            </label>
          ) : null}
        </div>
      </td>
    );
  }
  if (isRefType(field.type)) {
    const Icon = field.type === "event" ? Calendar : field.type === "user" ? User : null;
    const chip =
      "inline-flex h-6 max-w-72 shrink-0 items-center gap-1 rounded-full border border-line px-2 text-xs";
    return (
      <td {...held} className={`${base} relative`}>
        <div
          className="flex h-9 items-center gap-1 overflow-hidden"
          onClick={editable && !editing ? onEdit : undefined}
        >
          {cellRefs(value).map((ref) => {
            const inside = (
              <>
                {Icon ? <Icon className="size-3 shrink-0 text-faint" /> : null}
                <span className="truncate">{refTextOf(ref)}</span>
              </>
            );
            const key = refKey(field.id, ref);
            const event = eventOf(ref);
            return event ? (
              <button
                key={key}
                type="button"
                title={refTextOf(ref)}
                onClick={(click) => {
                  click.stopPropagation();
                  openEventDay(event);
                }}
                className={`${chip} hover:border-accent`}
              >
                {inside}
              </button>
            ) : (
              <span key={key} title={refTextOf(ref)} className={chip}>
                {inside}
              </span>
            );
          })}
          {editable && cellRefs(value).length === 0 ? (
            <span className="text-xs text-faint">{t(REF_EMPTY[field.type])}</span>
          ) : null}
        </div>
        {editing ? (
          <RefPicker
            field={{ ...field, type: field.type }}
            value={value}
            where={where}
            textOf={refTextOf}
            onFound={onFound}
            onCommit={onCommit}
            onCancel={onCancel}
          />
        ) : null}
      </td>
    );
  }
  if (field.type === "link") {
    const refs = Array.isArray(value) ? value.filter(isVaultRef) : [];
    return (
      <td {...held} className={`${base} relative`}>
        <div
          className="flex h-9 items-center gap-1 overflow-hidden"
          onClick={editable && !editing ? onEdit : undefined}
        >
          {refs.map((ref) => (
            <button
              key={`${ref.kind}:${ref.id}`}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onOpenRef(ref);
              }}
              className="inline-flex h-6 max-w-40 shrink-0 items-center gap-1 rounded-full border border-line px-2 text-xs text-fg hover:border-accent"
            >
              {ref.kind === "portfolio" ? (
                <Folder className="size-3 shrink-0 text-faint" />
              ) : (
                <FileText className="size-3 shrink-0 text-faint" />
              )}
              <span className="truncate">{refTitle(ref)}</span>
            </button>
          ))}
          {editable && refs.length === 0 ? (
            <span className="text-xs text-faint">{t("Vincular…")}</span>
          ) : null}
        </div>
        {editing ? (
          <LinkPicker
            refs={refs}
            targets={targets}
            refTitle={refTitle}
            onCommit={onCommit}
            onCancel={onCancel}
          />
        ) : null}
      </td>
    );
  }
  if (!editing) {
    return (
      <td
        {...held}
        className={`${base} truncate ${field.type === "number" ? "text-right tabular-nums" : ""} ${editable ? "cursor-text" : ""}`}
        title={text}
        onClick={editable ? onEdit : undefined}
      >
        {field.type === "select" && text ? (
          <span className="flex items-center gap-1 overflow-hidden">
            {chosenOptions(value).map((choice) => (
              <span
                key={choice}
                className="inline-flex h-6 max-w-full shrink-0 items-center rounded-full bg-accent/15 px-2 text-xs text-fg"
              >
                <span className="truncate">{choice}</span>
              </span>
            ))}
          </span>
        ) : (
          text
        )}
      </td>
    );
  }
  // No padding: the editor fills the cell, so a click beside it is not a click on blank space,
  // which the app-wide blank-click guard turns into a blur that closed the editor.
  return (
    <td {...held} className={`border-b border-l border-line p-0 ${pin ? PINNED : ""}`}>
      {field.type === "date" || field.type === "time" ? (
        <PickerEditor type={field.type} value={value} onCommit={onCommit} onCancel={onCancel} />
      ) : (
        <CellEditor field={field} value={value} onCommit={onCommit} onCancel={onCancel} />
      )}
    </td>
  );
}

/**
 * Native date and time inputs open a picker outside the page. Some browsers blur the input
 * while it is open or when a day is chosen, and the change can arrive after the blur, so
 * committing on blur closed the editor and lost the pick. This editor commits on Enter or Tab,
 * when focus moves to another element of the page, on a click outside the cell, and as soon as
 * a day is picked in the date picker. A partly typed date keeps the previous value.
 */
function PickerEditor({
  type,
  value,
  onCommit,
  onCancel,
}: {
  type: "date" | "time";
  value: CellValue;
  onCommit: (value: CellValue, move?: Move) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value === null ? "" : String(value));
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const typing = useRef(false);
  const latest = useRef({ onCommit, onCancel });
  latest.current = { onCommit, onCancel };
  const finish = (raw: string, move?: Move) => {
    if (done.current) return;
    done.current = true;
    const next = pickerValue(type, raw, input.current?.validity.badInput ?? false);
    if (next === undefined) latest.current.onCancel();
    else latest.current.onCommit(next, move);
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => {
    const outside = (event: MouseEvent) => {
      const cell = input.current?.parentElement;
      if (cell && event.target instanceof Node && cell.contains(event.target)) return;
      finishRef.current(input.current?.value ?? "");
    };
    window.addEventListener("mousedown", outside);
    return () => window.removeEventListener("mousedown", outside);
  }, []);
  return (
    <input
      ref={input}
      autoFocus
      type={type}
      value={draft}
      onChange={(event) => {
        const raw = event.target.value;
        setDraft(raw);
        // A change with no key held comes from the picker (or its clear button): save it.
        // The time picker changes hours and minutes one at a time, so it waits for the user.
        if (type === "date" && !typing.current) finish(raw);
      }}
      onKeyDown={(event) => {
        typing.current = true;
        if (event.key === "Enter") {
          event.preventDefault();
          finish(event.currentTarget.value, "down");
        } else if (event.key === "Tab") {
          event.preventDefault();
          finish(event.currentTarget.value, event.shiftKey ? "left" : "right");
        } else if (event.key === "Escape") {
          done.current = true;
          onCancel();
        }
      }}
      onKeyUp={() => {
        typing.current = false;
      }}
      onBlur={(event) => {
        typing.current = false;
        // Only a move to another element of the page ends the edit; a blur towards the
        // browser's picker, another window or blank space does not.
        if (event.relatedTarget) finish(event.currentTarget.value);
      }}
      className="h-9 w-full bg-inset px-2 text-sm outline-none ring-1 ring-accent ring-inset"
    />
  );
}

function CellEditor({
  field,
  value,
  onCommit,
  onCancel,
}: {
  field: TableField;
  value: CellValue;
  onCommit: (value: CellValue, move?: Move) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value === null ? "" : String(value));
  const done = useRef(false);
  const commit = (move?: Move) => {
    if (done.current) return;
    done.current = true;
    onCommit(draft === "" ? null : field.type === "number" ? Number(draft) : draft, move);
  };
  const keys = (event: React.KeyboardEvent) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commit("down");
    } else if (event.key === "Tab") {
      event.preventDefault();
      commit(event.shiftKey ? "left" : "right");
    } else if (event.key === "Escape") {
      done.current = true;
      onCancel();
    }
  };
  const className = "h-9 w-full bg-inset px-2 text-sm outline-none ring-1 ring-accent ring-inset";
  if (field.type === "select") {
    return <SelectEditor field={field} value={value} onCommit={onCommit} onCancel={onCancel} />;
  }
  return (
    <input
      autoFocus
      type={field.type === "number" ? "number" : "text"}
      step="any"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => commit()}
      onKeyDown={keys}
      className={`${className} ${field.type === "number" ? "text-right" : ""}`}
    />
  );
}

/** Custom dropdown avoids the native select closing immediately inside the cell editor. */
function PickList({
  value,
  options,
  onChange,
  className,
}: {
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const place = usePlacement(() => button.current, menu, open, 256);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menu.current?.contains(target) || button.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const label = options.find((option) => option.value === value)?.label ?? value;
  return (
    <>
      <button
        type="button"
        ref={button}
        aria-expanded={open}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={() => setOpen((current) => !current)}
        className={className}
      >
        <span className="min-w-0 flex-1 truncate">{label || "—"}</span>
      </button>
      {open
        ? createPortal(
            <div
              ref={menu}
              tabIndex={-1}
              role="listbox"
              data-ui="popover"
              className="fixed z-50 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-2xl"
              style={{ ...place, width: Math.max(button.current?.offsetWidth ?? 0, 180) }}
              onMouseDown={(event) => event.stopPropagation()}
            >
              {options.map((option) => (
                <button
                  key={option.value || "empty"}
                  type="button"
                  role="option"
                  aria-selected={option.value === value}
                  onClick={() => {
                    onChange(option.value);
                    setOpen(false);
                  }}
                  className={`flex h-9 w-full items-center rounded-md px-2 text-left text-sm hover:bg-elevated ${option.value === value ? "text-accent" : ""}`}
                >
                  <span className="truncate">{option.label}</span>
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/**
 * Selection-cell dropdown remains mounted while choosing; the native select lost focus and
 * unmounted too early.
 */
function SelectEditor({
  field,
  value,
  onCommit,
  onCancel,
}: {
  field: TableField;
  value: CellValue;
  onCommit: (value: CellValue, move?: Move) => void;
  onCancel: () => void;
}) {
  const many = isMultiple(field);
  const current = chosenOptions(value);
  const [chosen, setChosen] = useState<string[]>(current);
  const choices = useMemo(() => field.choices ?? [], [field.choices]);
  const options = useMemo(() => {
    const extra = current.filter((item) => !choices.includes(item));
    return [
      ...(many ? [] : [{ value: "", label: t("Ninguna") }]),
      ...choices.map((choice) => ({ value: choice, label: choice })),
      ...extra.map((item) => ({ value: item, label: item })),
    ];
    // current only adds what the column no longer offers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choices, many]);
  const anchor = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState(() =>
    Math.max(
      0,
      options.findIndex((option) => option.value === (current[0] ?? "")),
    ),
  );
  const place = usePlacement(() => anchor.current, menu, true, 256);
  const latest = useRef(chosen);
  latest.current = chosen;
  /** Several values are saved together when the list closes. */
  const finish = (move?: Move) => onCommit(latest.current.length ? latest.current : null, move);
  const pick = (option: string) => {
    if (!many) {
      onCommit(option || null);
      return;
    }
    setChosen((list) =>
      list.includes(option) ? list.filter((item) => item !== option) : [...list, option],
    );
  };
  useEffect(() => {
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menu.current?.contains(target) || anchor.current?.contains(target)) return;
      if (many) finish();
      else onCancel();
    };
    const onKey = (event: KeyboardEvent) => {
      // The Tab that came here from the cell beside is still on its way up: it is not for us.
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setCursor((index) => Math.min(options.length - 1, index + 1));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setCursor((index) => Math.max(0, index - 1));
      } else if (event.key === " " && many) {
        event.preventDefault();
        const option = options[Math.max(0, Math.min(cursor, options.length - 1))];
        if (option) pick(option.value);
      } else if (event.key === "Enter") {
        event.preventDefault();
        if (many) {
          finish();
          return;
        }
        const option = options[Math.max(0, Math.min(cursor, options.length - 1))];
        onCommit(option ? option.value || null : null);
      } else if (event.key === "Tab") {
        event.preventDefault();
        const move = event.shiftKey ? "left" : "right";
        const option = options[Math.max(0, Math.min(cursor, options.length - 1))];
        if (many) finish(move);
        else onCommit(option?.value || null, move);
      }
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
    // finish and pick read the latest choice through refs and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onCancel, onCommit, options, cursor, many]);
  // The keyboard is here, and the cell comes into view.
  useEffect(() => anchor.current?.focus(), []);
  const shown = many ? chosen : current;
  return (
    <>
      <div
        ref={anchor}
        tabIndex={-1}
        className="flex h-9 items-center bg-inset px-2 text-sm ring-1 ring-accent outline-none ring-inset"
      >
        <span className="truncate">{shown.join(", ") || t("Ninguna")}</span>
      </div>
      {createPortal(
        <div
          ref={menu}
          tabIndex={-1}
          role="listbox"
          aria-multiselectable={many || undefined}
          data-ui="popover"
          className="fixed z-50 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-2xl"
          style={{
            ...place,
            width: Math.min(280, Math.max(anchor.current?.offsetWidth ?? 0, 180)),
          }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          {choices.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-faint">{t("Opciones, separadas por comas")}</p>
          ) : null}
          {options.map((option, index) => {
            const on = many ? chosen.includes(option.value) : option.value === (current[0] ?? "");
            return (
              <button
                key={option.value || "empty"}
                type="button"
                role="option"
                aria-selected={on}
                onMouseEnter={() => setCursor(index)}
                onClick={() => pick(option.value)}
                className={`flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-elevated ${on ? "text-accent" : ""} ${index === cursor ? "bg-elevated" : ""}`}
              >
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {many && on ? <Check className="size-3.5 shrink-0" /> : null}
              </button>
            );
          })}
          {many ? (
            <div className="mt-1 flex justify-end border-t border-line px-1 pt-1">
              <button
                type="button"
                onClick={() => finish()}
                className="h-8 rounded-md bg-accent px-3 text-xs font-medium text-accent-fg"
              >
                {t("Listo")}
              </button>
            </div>
          ) : null}
        </div>,
        document.body,
      )}
    </>
  );
}

/** Choose vault notes, files or portfolios for a link cell. */
function LinkPicker({
  refs,
  targets,
  refTitle,
  onCommit,
  onCancel,
}: {
  refs: VaultRef[];
  targets: Target[];
  refTitle: (ref: VaultRef) => string;
  onCommit: (value: CellValue) => void;
  onCancel: () => void;
}) {
  const [chosen, setChosen] = useState<VaultRef[]>(refs);
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(chosen);
  latest.current = chosen;
  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node))
        onCommit(latest.current.length ? latest.current : null);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [onCommit]);
  const needle = query.trim().toLowerCase();
  const has = (target: Target) =>
    chosen.some((item) => item.id === target.id && item.kind === target.kind);
  const options = targets
    .filter((target) => !has(target) && (!needle || target.title.toLowerCase().includes(needle)))
    .slice(0, 40);
  return (
    <CellPanel
      panel={ref}
      onKeyDown={(event) => {
        if (event.key === "Escape") onCancel();
      }}
    >
      {chosen.length ? (
        <div className="mb-2 flex flex-wrap gap-1">
          {chosen.map((item) => (
            <span
              key={`${item.kind}:${item.id}`}
              className="inline-flex h-6 max-w-full items-center gap-1 rounded-full border border-line pr-1 pl-2 text-xs"
            >
              <span className="truncate">{refTitle(item)}</span>
              <button
                type="button"
                aria-label={t("Quitar")}
                onClick={() =>
                  setChosen((current) =>
                    current.filter((other) => !(other.id === item.id && other.kind === item.kind)),
                  )
                }
                className="grid size-5 place-items-center rounded-full text-faint hover:text-fg"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <input
        autoFocus
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") onCommit(chosen.length ? chosen : null);
        }}
        placeholder={t("Buscar notas, archivos o portafolios")}
        className="h-9 w-full rounded-md border border-line bg-inset px-2 outline-none"
      />
      <ul className="mt-1 max-h-64 overflow-y-auto">
        {options.map((target) => {
          const Icon = target.kind === "portfolio" ? Folder : target.file ? File : FileText;
          return (
            <li key={`${target.kind}:${target.id}`}>
              <button
                type="button"
                onClick={() =>
                  setChosen((current) => [...current, { id: target.id, kind: target.kind }])
                }
                className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-elevated"
              >
                <Icon className="size-3.5 shrink-0 text-faint" />
                <span className="min-w-0 flex-1 truncate">{target.title}</span>
                <span className="max-w-[40%] shrink-0 truncate text-xs text-faint">
                  {target.place}
                </span>
              </button>
            </li>
          );
        })}
        {options.length === 0 ? (
          <li className="px-2 py-2 text-xs text-faint">{t("Nada coincide.")}</li>
        ) : null}
      </ul>
      <div className="mt-2 flex justify-end">
        <button
          type="button"
          onClick={() => onCommit(chosen.length ? chosen : null)}
          className="h-8 rounded-md bg-accent px-3 text-xs font-medium text-accent-fg"
        >
          {t("Listo")}
        </button>
      </div>
    </CellPanel>
  );
}

/** Choose rows of the related table, people or calendar events for a cell. */
function RefPicker({
  field,
  value,
  where,
  textOf,
  onFound,
  onCommit,
  onCancel,
}: {
  field: TableField & { type: RefType };
  value: CellValue;
  where: { docId: string; shareId?: string };
  textOf: (ref: CellRef) => string;
  onFound: (choices: RefChoice[]) => void;
  onCommit: (value: CellValue) => void;
  onCancel: () => void;
}) {
  const [chosen, setChosen] = useState<CellValue>(value);
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(chosen);
  latest.current = chosen;
  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) onCommit(latest.current);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [onCommit]);
  if (field.type === "relation" && !field.relatedTableId) {
    return (
      <CellPanel panel={box}>
        <p className="text-xs text-muted">{t("Elige una tabla en la columna.")}</p>
        <button type="button" onClick={onCancel} className="mt-2 block text-xs text-accent">
          {t("Cerrar")}
        </button>
      </CellPanel>
    );
  }
  return (
    <CellPanel
      panel={box}
      onKeyDown={(event) => {
        if (event.key === "Escape") onCancel();
      }}
    >
      <RefChooser
        autoFocus
        field={field}
        value={chosen}
        where={where}
        textOf={textOf}
        onChange={setChosen}
        onFound={onFound}
        onEnter={() => onCommit(chosen)}
      />
      <div className="mt-2 flex justify-end">
        <button
          type="button"
          onClick={() => onCommit(chosen)}
          className="h-8 rounded-md bg-accent px-3 text-xs font-medium text-accent-fg"
        >
          {t("Listo")}
        </button>
      </div>
    </CellPanel>
  );
}

/**
 * What a cell or heading opens to choose in, over the page and not inside the table: the table
 * scrolls and would cut it at its last rows and columns.
 */
function CellPanel({
  panel,
  className = "w-80 p-2 text-sm",
  onKeyDown,
  children,
}: {
  panel: RefObject<HTMLDivElement | null>;
  className?: string;
  onKeyDown?: (event: React.KeyboardEvent) => void;
  children: ReactNode;
}) {
  const mark = useRef<HTMLSpanElement>(null);
  const place = usePlacement(() => mark.current?.parentElement, panel);
  return (
    <>
      <span ref={mark} hidden />
      {createPortal(
        <div
          ref={panel}
          data-ui="popover"
          className={`fixed z-50 overflow-y-auto rounded-lg border border-line bg-surface shadow-2xl ${className}`}
          style={place}
          onKeyDown={onKeyDown}
        >
          {children}
        </div>,
        document.body,
      )}
    </>
  );
}
