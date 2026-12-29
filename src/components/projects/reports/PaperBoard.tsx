import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Download,
  Ellipsis,
  Eye,
  FileText,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN, PRIMARY } from "@/app/projects/look";
import {
  ADDS,
  BLOCK_NAME,
  leftPaper,
  makePaper,
  nameOfBlock,
  newBlock,
  startOf,
  STARTS,
  type LeftPaper,
  type Read,
} from "@/app/projects/paper";
import type { OnPaper } from "@/app/projects/paper-pdf";
import { savePdf } from "@/app/projects/save-pdf";
import { failed, useWorkNews } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Sure } from "@/components/chat/Sure";
import type { ContextItem } from "@/components/ui/ContextMenu";
import { MenuButton } from "@/components/ui/MenuButton";
import { Select } from "@/components/ui/Select";
import {
  layoutSchema,
  MOST_BLOCKS,
  querySchema,
  SHEETS,
  type Paper,
  type PaperBlock,
} from "@/domain/projects/query";
import { useCurrentUser } from "@/lib/auth/use-current-user";
import type { ReadProject } from "@/server/projects/projects";
import type { WorkOptions } from "@/server/projects/query";
import type { SavedView } from "@/server/projects/views";
import { workOptions, workViewRemove, workViews } from "@/server/work-views.functions";
import { SaveDialog } from "../views/ViewDialogs";
import { BlockSetup } from "./BlockSetup";
import { PaperPreview } from "./PaperPreview";

const TOOL =
  "grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg disabled:opacity-30";
const SHEET_NAME: Record<Paper["size"], string> = { a4: "A4", a3: "A3", letter: "Carta" };

/**
 * A report on paper, designed: which parts it has and in what order, with its sheets beside it as
 * they will come out. Each part also goes out alone, and the design is kept as a template.
 */
export function PaperBoard({ project, manages }: { project: ReadProject; manages: boolean }) {
  const { id: projectId } = project;
  const by = useCurrentUser()?.displayName ?? "";
  const [now, setNow] = useState<LeftPaper>(
    () => leftPaper.get(projectId) ?? { paper: startOf("status"), templateId: "status" },
  );
  const { paper, templateId } = now;
  const [options, setOptions] = useState<WorkOptions | null>(null);
  const [saved, setSaved] = useState<SavedView[]>([]);
  const [error, setError] = useState("");
  const [made, setMade] = useState<OnPaper | null>(null);
  const [wrong, setWrong] = useState("");
  const [busy, setBusy] = useState(true);
  const [sending, setSending] = useState(false);
  const [open, setOpen] = useState("");
  const [page, setPage] = useState<{ number: number } | null>(null);
  const [dialog, setDialog] = useState<"save" | "remove" | null>(null);
  const [news, setNews] = useState(0);
  const read = useRef<Read>(new Map());
  const list = useRef<HTMLOListElement>(null);

  const show = (paper: Paper, id = templateId) => {
    leftPaper.set(projectId, { paper, templateId: id });
    setNow({ paper, templateId: id });
  };
  const setBlocks = (blocks: PaperBlock[]) => show({ ...paper, blocks });
  const change = (id: string, next: PaperBlock) =>
    setBlocks(paper.blocks.map((one) => (one.id === id ? next : one)));

  const readSaved = async () => {
    const answer = await workViews({ data: { projectId } }).catch(() => null);
    if (answer?.ok) setSaved(answer.views.filter((one) => one.kind === "paper"));
  };
  useEffect(() => {
    let live = true;
    void workOptions({ data: { projectId } })
      .catch(() => null)
      .then((answer) => {
        if (!live) return;
        if (answer?.ok) setOptions(answer);
        else setError(failed(answer).error);
      });
    void readSaved();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each project
  }, [projectId]);
  useWorkNews(
    (event) => event.projectId === projectId,
    () => {
      read.current = new Map();
      setNews((count) => count + 1);
    },
  );

  const template = saved.find((one) => one.id === templateId);
  const ready = STARTS.find((one) => one.id === templateId);
  const name = template?.name ?? (ready ? t(ready.name) : t("Informe"));
  const title = `${name} · ${project.name}`;
  const turn = useRef(0);
  useEffect(() => {
    if (!options) return;
    const mine = (turn.current += 1);
    setBusy(true);
    // While they design, only the last one is made.
    const timer = setTimeout(() => {
      makePaper(paper, title, { project, options, by }, { read: read.current })
        .then((done) => {
          if (mine !== turn.current) return;
          setMade(done);
          setWrong("");
        })
        .catch(() => mine === turn.current && setWrong("No se pudo completar."))
        .finally(() => mine === turn.current && setBusy(false));
    }, 350);
    return () => clearTimeout(timer);
  }, [paper, title, project, options, by, news]);

  if (error)
    return (
      <p role="alert" className="text-sm text-danger">
        {t(error)}
      </p>
    );
  if (!options) return <p className="text-sm text-muted">{t("Cargando…")}</p>;

  const send = async (only?: PaperBlock) => {
    setSending(true);
    try {
      const file = only ? `${nameOfBlock(only)} · ${project.name}` : title;
      const done = await makePaper(
        paper,
        file,
        { project, options, by },
        only ? { only: only.id } : {},
      );
      savePdf(done.blob, file);
      toast(t("Informe descargado"));
    } catch {
      toast(t("No se pudo completar."), "danger");
    } finally {
      setSending(false);
    }
  };
  const choose = (id: string) => {
    const kept = saved.find((one) => one.id === id)?.layout.paper;
    setOpen("");
    if (kept) show(kept, id);
    else if (STARTS.some((one) => one.id === id)) show(startOf(id), id);
  };
  const move = (at: number, by: number, button: "up" | "down") => {
    const blocks = [...paper.blocks];
    const [one] = blocks.splice(at, 1);
    blocks.splice(at + by, 0, one!);
    setBlocks(blocks);
    // The button goes with its part; at the end of the way, the other one.
    requestAnimationFrame(() => {
      const row = list.current?.querySelector(`[data-block="${one!.id}"]`);
      const [first, other] = button === "up" ? ["up", "down"] : ["down", "up"];
      (
        row?.querySelector<HTMLElement>(`[data-go="${first}"]:not(:disabled)`) ??
        row?.querySelector<HTMLElement>(`[data-go="${other}"]`)
      )?.focus();
    });
  };
  const goTo = (id: string) => {
    const number = made?.at.get(id);
    if (number) setPage({ number });
  };
  const shared = saved.filter((one) => !one.mine);
  const own = saved.filter((one) => one.mine);
  const menu = (): ContextItem[] => [
    { label: t("Guardar como plantilla"), onClick: () => setDialog("save") },
    ...(template && (template.mine || manages)
      ? [{ label: t("Quitar esta plantilla"), danger: true, onClick: () => setDialog("remove") }]
      : []),
  ];

  return (
    <div
      data-ui="paper"
      className="grid min-w-0 grid-cols-1 gap-4 @4xl:h-full @4xl:min-h-96 @4xl:grid-rows-[auto_minmax(0,1fr)]"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Select
          label={t("Plantilla")}
          value={template || ready ? templateId : ""}
          onChange={choose}
          className="w-full text-sm @xl:w-80"
        >
          {template || ready ? null : <option value="">{t("Informe sin guardar")}</option>}
          {[
            { name: t("Del proyecto"), of: shared },
            { name: t("Mías"), of: own },
          ].map(({ name, of }) =>
            of.length ? (
              <optgroup key={name} label={name}>
                {of.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </optgroup>
            ) : null,
          )}
          <optgroup label={t("Para empezar")}>
            {STARTS.map((one) => (
              <option key={one.id} value={one.id}>
                {t(one.name)}
              </option>
            ))}
          </optgroup>
        </Select>
        <span role="status" className="text-sm text-muted">
          {busy
            ? t("Preparando…")
            : made
              ? made.pages === 1
                ? t("1 página")
                : t("{0} páginas", { 0: made.pages })
              : ""}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" disabled={sending} onClick={() => void send()} className={PRIMARY}>
            <FileText aria-hidden="true" className="size-4" />
            {t("Descargar PDF")}
          </button>
          <MenuButton label={t("Más opciones")} items={menu} className={TOOL}>
            <Ellipsis aria-hidden="true" className="size-4" />
          </MenuButton>
        </div>
      </div>
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 @4xl:min-h-0 @4xl:grid-cols-[21rem_minmax(0,1fr)] @4xl:grid-rows-[minmax(0,1fr)]">
        <section
          aria-label={t("Diseño del informe")}
          data-ui="paper-setup"
          className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-xl border border-line bg-surface p-4 @4xl:max-h-full @4xl:overflow-y-auto"
        >
          <div className="grid grid-cols-2 gap-2">
            <Select
              label={t("Tamaño de la hoja")}
              value={paper.size}
              onChange={(size) => show({ ...paper, size: size as Paper["size"] })}
              className="text-sm"
            >
              {SHEETS.map((size) => (
                <option key={size} value={size}>
                  {t(SHEET_NAME[size])}
                </option>
              ))}
            </Select>
            <Select
              label={t("Orientación")}
              value={paper.landscape ? "landscape" : "portrait"}
              onChange={(way) => show({ ...paper, landscape: way === "landscape" })}
              className="text-sm"
            >
              <option value="portrait">{t("Vertical")}</option>
              <option value="landscape">{t("Horizontal")}</option>
            </Select>
          </div>
          <ol ref={list} aria-label={t("Partes del informe")} className="grid gap-2">
            {paper.blocks.map((block, at) => {
              const said = nameOfBlock(block);
              const on = open === block.id;
              return (
                <li
                  key={block.id}
                  data-block={block.id}
                  data-kind={block.kind}
                  className="min-w-0 rounded-md border border-line"
                >
                  {/* The whole row lights up, as one thing: its name and its buttons. */}
                  <div
                    className={`flex items-center rounded-[inherit] hover:bg-elevated ${on ? "rounded-b-none" : ""}`}
                  >
                    <button
                      type="button"
                      aria-expanded={on}
                      title={said}
                      onClick={() => {
                        setOpen(on ? "" : block.id);
                        if (!on) goTo(block.id);
                      }}
                      className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md pl-3 text-left text-sm"
                    >
                      <ChevronDown
                        aria-hidden="true"
                        className={`size-4 shrink-0 text-muted transition-transform ${on ? "" : "-rotate-90"}`}
                      />
                      <span className="min-w-0 flex-1 truncate">{said}</span>
                    </button>
                    <button
                      type="button"
                      data-go="up"
                      disabled={at === 0}
                      aria-label={t("Subir {0}", { 0: said })}
                      title={t("Subir")}
                      onClick={() => move(at, -1, "up")}
                      className={TOOL}
                    >
                      <ArrowUp aria-hidden="true" className="size-4" />
                    </button>
                    <button
                      type="button"
                      data-go="down"
                      disabled={at === paper.blocks.length - 1}
                      aria-label={t("Bajar {0}", { 0: said })}
                      title={t("Bajar")}
                      onClick={() => move(at, 1, "down")}
                      className={TOOL}
                    >
                      <ArrowDown aria-hidden="true" className="size-4" />
                    </button>
                    <button
                      type="button"
                      disabled={paper.blocks.length === 1}
                      aria-label={t("Quitar {0}", { 0: said })}
                      title={t("Quitar")}
                      onClick={() => setBlocks(paper.blocks.filter((one) => one !== block))}
                      className={TOOL}
                    >
                      <X aria-hidden="true" className="size-4" />
                    </button>
                  </div>
                  {on ? (
                    <div className="grid gap-3 border-t border-line p-3">
                      <BlockSetup
                        block={block}
                        kindName={t(BLOCK_NAME[block.kind])}
                        projectId={projectId}
                        options={options}
                        onChange={(next) => change(block.id, next)}
                      />
                      <div className="flex flex-wrap gap-2">
                        <button type="button" onClick={() => goTo(block.id)} className={PLAIN}>
                          <Eye aria-hidden="true" className="size-4" />
                          {t("Ver dónde queda")}
                        </button>
                        <button
                          type="button"
                          disabled={sending}
                          onClick={() => void send(block)}
                          className={PLAIN}
                        >
                          <Download aria-hidden="true" className="size-4" />
                          {t("Descargar solo esto")}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
          {paper.blocks.length < MOST_BLOCKS ? (
            <Select
              label={t("Añadir una parte")}
              value=""
              onChange={(add) => {
                if (!add) return;
                const block = newBlock(add);
                setBlocks([...paper.blocks, block]);
                setOpen(block.id);
              }}
              className="text-sm"
            >
              <option value="">{t("Añadir una parte…")}</option>
              {ADDS.map((one) => (
                <option key={one.id} value={one.id}>
                  {t(one.name)}
                </option>
              ))}
            </Select>
          ) : null}
        </section>
        {wrong ? (
          <p role="alert" className="text-sm text-danger">
            {t(wrong)}
          </p>
        ) : made ? (
          <PaperPreview blob={made.blob} stale={busy} page={page} />
        ) : (
          <p className="text-sm text-muted">{t("Preparando la vista previa…")}</p>
        )}
      </div>
      {dialog === "save" ? (
        <SaveDialog
          title={t("Guardar como plantilla")}
          view={{
            kind: "paper",
            query: querySchema.parse({}),
            layout: layoutSchema.parse({ paper }),
          }}
          projectId={projectId}
          manages={manages}
          saved={template && (template.mine || manages) ? template : undefined}
          onClose={() => setDialog(null)}
          onSaved={(id) => {
            setDialog(null);
            toast(t("Plantilla guardada"));
            void readSaved().then(() => show(paper, id));
          }}
        />
      ) : dialog === "remove" && template ? (
        <Sure
          title={t("Quitar plantilla")}
          text={
            template.mine
              ? t("Se quita «{0}». Los paquetes no cambian.", { 0: template.name })
              : t("Se quita «{0}» para todo el proyecto. Los paquetes no cambian.", {
                  0: template.name,
                })
          }
          action={t("Quitar")}
          onClose={() => setDialog(null)}
          onYes={async () => {
            const answer = await workViewRemove({ data: { id: template.id } }).catch(() => null);
            setDialog(null);
            if (!answer?.ok) return toast(t(failed(answer).error), "danger");
            show(paper, "");
            await readSaved();
          }}
        />
      ) : null}
    </div>
  );
}
