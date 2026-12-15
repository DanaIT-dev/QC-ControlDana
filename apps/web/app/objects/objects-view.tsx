'use client';

import type { ObjectsDirectoryResponse } from '@sgr-registry/contracts';
import { OBJECTS_DIRECTORY_PAGE_SIZES, responsibleEngineerNotice } from '@sgr-registry/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { toast } from 'sonner';
import { PersonName } from '@/components/person-name';
import { personOption } from '@/lib/lookups';
import { DirectoryCombobox } from '@/components/directory-combobox';
import {
  DirectoryCreateDialogs,
  type DirectoryQuickCreateRequest,
} from '@/components/directory-create-dialogs';
import { EditPropertyObjectDialog } from '@/components/edit-property-object-dialog';
import { PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ApiError } from '../../lib/command-api';
import { formatCalendarDate } from '../../lib/registry-url';
import { objectTableColumns } from '../../lib/objects-table-layout';
import { readPageSizePreference, writePageSizePreference } from '../../lib/page-size-preference';
import { queryKeys } from '../../lib/query-keys';
import {
  fetchObjectsDirectory,
  linkObjectResponsibleEngineer,
  createPropertyObject,
} from '../../lib/objects-api';

const STICKY_SCROLL_MARGIN =
  'scroll-mt-[calc(var(--objects-sticky-top,4rem)+var(--objects-toolbar-height,0px)+var(--objects-thead-height,0px)+8px)]';

function emptyDash(value: string | null | undefined): string {
  return value && value.trim().length > 0 ? value : '—';
}

export function ObjectsView({
  csrfToken,
  canManageLinks,
}: {
  csrfToken: string;
  canManageLinks: boolean;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const query = useMemo(() => {
    const page = Number.parseInt(params.get('page') ?? '1', 10);
    const pageSize = Number.parseInt(params.get('pageSize') ?? '20', 10);
    const statusParam = params.get('status');
    const status: 'ACTIVE' | 'ARCHIVED' | 'ALL' | undefined =
      statusParam === 'ALL' || statusParam === 'ARCHIVED' || statusParam === 'ACTIVE'
        ? statusParam
        : undefined;
    return {
      search: params.get('search') ?? '',
      responsibleEngineer: params.get('responsibleEngineer') ?? '',
      page: Number.isInteger(page) && page > 0 ? page : 1,
      pageSize: (OBJECTS_DIRECTORY_PAGE_SIZES as readonly number[]).includes(pageSize)
        ? (pageSize as (typeof OBJECTS_DIRECTORY_PAGE_SIZES)[number])
        : 20,
      status,
    };
  }, [params]);
  const [searchDraft, setSearchDraft] = useState(query.search);
  const queryRef = useRef(query);
  queryRef.current = query;

  useEffect(() => {
    setSearchDraft(query.search);
  }, [query.search]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      const current = queryRef.current;
      const trimmed = searchDraft.trim();
      const applied = current.search;
      if (trimmed === applied || (trimmed.length === 1 && !applied)) {
        return;
      }
      navigate({
        ...current,
        page: 1,
        search: trimmed.length >= 2 ? trimmed : '',
      });
    }, 350);
    return () => window.clearTimeout(handle);
  }, [searchDraft]);

  const listQuery = useQuery({
    queryKey: queryKeys.objects.list(query),
    queryFn: () => fetchObjectsDirectory(query),
  });
  const queryClient = useQueryClient();
  const engineersQuery = useQuery({
    queryKey: ['users', 'responsible-engineers'],
    enabled: canManageLinks,
    queryFn: async () => {
      const response = await fetch(
        '/api/users?role=RESPONSIBLE_ENGINEER&status=ACTIVE&pageSize=100',
        { credentials: 'include' },
      );
      if (!response.ok) {
        throw new Error('users');
      }
      return (await response.json()) as {
        items: Array<{
          id: string;
          lastName?: string;
          firstName?: string;
          middleName?: string | null;
          fullName: string;
        }>;
      };
    },
  });
  const [linkTarget, setLinkTarget] = useState<ObjectsDirectoryResponse['items'][number] | null>(
    null,
  );
  const [directoryTarget, setDirectoryTarget] = useState<
    ObjectsDirectoryResponse['items'][number] | null
  >(null);
  const [editTarget, setEditTarget] = useState<ObjectsDirectoryResponse['items'][number] | null>(
    null,
  );
  const [createOpen, setCreateOpen] = useState(false);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [stickyTop, setStickyTop] = useState(64);
  const [toolbarHeight, setToolbarHeight] = useState(0);
  const [toolbarFrame, setToolbarFrame] = useState({ left: 0, width: 0 });

  useLayoutEffect(() => {
    const root = document.documentElement;
    const apply = () => {
      const header = document.querySelector('header');
      const toolbar = toolbarRef.current;
      const main = document.querySelector('main');
      const thead = document.querySelector('[data-slot="objects-table-scroll"] thead');
      const headerHeight = Math.round(header?.getBoundingClientRect().height ?? 64);
      const frame = main?.getBoundingClientRect();
      if (toolbar && frame && frame.width > 0) {
        toolbar.style.left = `${frame.left}px`;
        toolbar.style.width = `${frame.width}px`;
      }
      const nextToolbarHeight = Math.round(toolbar?.getBoundingClientRect().height ?? 0);
      const theadHeight = thead?.getBoundingClientRect().height ?? 0;
      setStickyTop(headerHeight);
      setToolbarHeight(nextToolbarHeight);
      if (frame) {
        const left = Math.round(frame.left);
        const width = Math.round(frame.width);
        setToolbarFrame((current) =>
          current.left === left && current.width === width ? current : { left, width },
        );
      }
      root.style.setProperty('--objects-thead-height', `${theadHeight}px`);
      root.style.scrollPaddingTop = `${headerHeight + nextToolbarHeight + theadHeight}px`;
    };
    apply();
    const observer = new ResizeObserver(apply);
    const header = document.querySelector('header');
    const main = document.querySelector('main');
    const thead = document.querySelector('[data-slot="objects-table-scroll"] thead');
    if (header) {
      observer.observe(header);
    }
    if (main) {
      observer.observe(main);
    }
    if (toolbarRef.current) {
      observer.observe(toolbarRef.current);
    }
    if (thead) {
      observer.observe(thead);
    }
    window.addEventListener('resize', apply);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', apply);
      root.style.removeProperty('--objects-thead-height');
      root.style.scrollPaddingTop = '';
    };
  }, [listQuery.data?.canCreate, listQuery.isLoading, listQuery.data?.items.length]);

  useEffect(() => {
    if (params.has('pageSize')) {
      return;
    }
    const stored = readPageSizePreference('sgr.objects.pageSize', OBJECTS_DIRECTORY_PAGE_SIZES, 20);
    if (stored === query.pageSize) {
      return;
    }
    navigate({
      ...query,
      page: 1,
      pageSize: stored as (typeof OBJECTS_DIRECTORY_PAGE_SIZES)[number],
    });
  }, [params, query.pageSize]);

  function navigate(next: typeof query) {
    const nextParams = new URLSearchParams();
    if (next.search) {
      nextParams.set('search', next.search);
    }
    if (next.responsibleEngineer) {
      nextParams.set('responsibleEngineer', next.responsibleEngineer);
    }
    if (next.status && next.status !== 'ACTIVE') {
      nextParams.set('status', next.status);
    }
    if (next.page > 1) {
      nextParams.set('page', String(next.page));
    }
    if (next.pageSize !== 20) {
      nextParams.set('pageSize', String(next.pageSize));
    }
    const href = nextParams.size > 0 ? `/objects?${nextParams.toString()}` : '/objects';
    router.replace(href, { scroll: false });
  }

  const data = listQuery.data;
  const rows = data?.items ?? [];
  const totalCount = data?.totalCount ?? 0;
  const totalPages = data?.totalPages ?? 0;
  const page = data?.page ?? query.page;
  const pageSize = data?.pageSize ?? query.pageSize;
  const from = totalCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, totalCount);

  return (
    <div
      className="min-w-0 space-y-4"
      style={
        {
          '--objects-sticky-top': `${stickyTop}px`,
          '--objects-toolbar-height': `${toolbarHeight}px`,
        } as CSSProperties
      }
    >
      <div aria-hidden="true" style={{ height: toolbarHeight }} />
      <div
        ref={toolbarRef}
        data-slot="objects-toolbar"
        className="fixed z-30 border-b bg-background px-3 pb-3 shadow-sm md:px-6 lg:px-8 xl:px-4 2xl:px-6"
        style={{ top: stickyTop, left: toolbarFrame.left, width: toolbarFrame.width }}
      >
        <PageHeader
          className="mb-0"
          title="Объекты"
          description={totalCount > 0 ? `Всего ${totalCount}` : 'Каталог объектов строительства'}
          actions={
            data?.canCreate ? (
              <Button
                type="button"
                className="min-h-11 w-full sm:w-auto"
                onClick={() => setCreateOpen(true)}
              >
                Добавить объект
              </Button>
            ) : null
          }
        />
      </div>
      <div className="flex flex-col gap-3 md:flex-row md:items-end">
        <label className="grid min-w-0 flex-1 gap-1">
          <span className="text-sm font-medium">Поиск</span>
          <Input
            value={searchDraft}
            onChange={(event) => setSearchDraft(event.target.value)}
            placeholder="Объект, адрес или ФИО"
            aria-label="Поиск по объектам"
            className="min-h-11"
          />
        </label>
        <label className="grid min-w-0 gap-1 md:w-72">
          <span className="text-sm font-medium">Ответственный инженер</span>
          <Select
            value={query.responsibleEngineer || 'ALL'}
            onValueChange={(value) =>
              navigate({
                ...query,
                page: 1,
                responsibleEngineer: value === 'ALL' ? '' : value,
              })
            }
          >
            <SelectTrigger aria-label="Ответственный инженер" className="min-h-11">
              <SelectValue placeholder="Все" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">Все</SelectItem>
              {(data?.responsibleEngineerOptions ?? []).map((name) => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
        {data?.canEdit ? (
          <label className="grid min-w-0 gap-1 md:w-56">
            <span className="text-sm font-medium">Статус</span>
            <Select
              value={query.status ?? 'ACTIVE'}
              onValueChange={(value) =>
                navigate({
                  ...query,
                  page: 1,
                  status: value as 'ACTIVE' | 'ARCHIVED' | 'ALL',
                })
              }
            >
              <SelectTrigger aria-label="Статус объекта" className="min-h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ACTIVE">Активные</SelectItem>
                <SelectItem value="ARCHIVED">Архивные</SelectItem>
                <SelectItem value="ALL">Все</SelectItem>
              </SelectContent>
            </Select>
          </label>
        ) : null}
      </div>
      {listQuery.isError ? (
        <ErrorState
          title="Не удалось загрузить объекты"
          description="Повторите попытку."
          onRetry={() => void listQuery.refetch()}
        />
      ) : null}
      {!listQuery.isError && listQuery.isLoading ? <TableSkeleton /> : null}
      {!listQuery.isError && !listQuery.isLoading && rows.length === 0 ? (
        <EmptyState title="Нет объектов" description="По текущим условиям ничего не найдено." />
      ) : null}
      {!listQuery.isError && !listQuery.isLoading && rows.length > 0 ? (
        <>
          <div className="hidden min-w-0 md:block">
            <ObjectsTable
              data={data!}
              canManageLinks={canManageLinks}
              canEdit={Boolean(data?.canEdit)}
              stickyTop={stickyTop}
              toolbarHeight={toolbarHeight}
              onAssign={setLinkTarget}
              onDirectoryLink={setDirectoryTarget}
              onEdit={setEditTarget}
            />
          </div>
          <div className="md:hidden">
            <ObjectsCards
              data={data!}
              canManageLinks={canManageLinks}
              canEdit={Boolean(data?.canEdit)}
              onAssign={setLinkTarget}
              onDirectoryLink={setDirectoryTarget}
              onEdit={setEditTarget}
            />
          </div>
        </>
      ) : null}
      <div className="flex flex-col gap-3 rounded-md border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted-foreground">
          {from}–{to} из {totalCount}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            Строк на странице
            <Select
              value={String(pageSize)}
              onValueChange={(value) => {
                const pageSize = Number(value) as 20 | 50;
                writePageSizePreference('sgr.objects.pageSize', pageSize);
                navigate({ ...query, page: 1, pageSize });
              }}
            >
              <SelectTrigger aria-label="Строк на странице" className="w-22 min-h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {OBJECTS_DIRECTORY_PAGE_SIZES.map((size) => (
                  <SelectItem key={size} value={String(size)}>
                    {size}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="min-h-11 min-w-11"
              disabled={page <= 1}
              aria-label="Назад"
              onClick={() => navigate({ ...query, page: page - 1 })}
            >
              <ChevronLeft />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="min-h-11 min-w-11"
              disabled={page >= totalPages}
              aria-label="Вперёд"
              onClick={() => navigate({ ...query, page: page + 1 })}
            >
              <ChevronRight />
            </Button>
          </div>
        </div>
      </div>
      {createOpen && data?.canCreate ? (
        <CreateObjectDialog
          csrfToken={csrfToken}
          engineers={data.createEngineerOptions}
          canRegisterEngineer={canManageLinks}
          onClose={() => setCreateOpen(false)}
          onSaved={async () => {
            setCreateOpen(false);
            await queryClient.invalidateQueries({ queryKey: queryKeys.objects.list(query) });
          }}
        />
      ) : null}
      {/* A new directory query has no data until it resolves. Unmounting the
          editor in that gap drops the typed dates, and the next save clears them. */}
      {editTarget && (data === undefined || data.canEdit) ? (
        <EditPropertyObjectDialog
          csrfToken={csrfToken}
          engineers={data?.createEngineerOptions ?? []}
          target={{
            id: editTarget.id,
            version: editTarget.version,
            name: editTarget.name,
            address: editTarget.address,
            active: editTarget.active,
            commissionedAt: editTarget.commissionedAt,
            warrantyEndsAt: editTarget.warrantyEndsAt,
            responsibleEngineerIds: editTarget.responsibleEngineers
              .filter((engineer) => engineer.linked)
              .map((engineer) => engineer.id),
          }}
          onClose={() => setEditTarget(null)}
          onSaved={async () => {
            setEditTarget(null);
            await queryClient.invalidateQueries({ queryKey: queryKeys.objects.all });
          }}
        />
      ) : null}
      {directoryTarget ? (
        <DirectoryLinkDialog
          object={directoryTarget}
          engineers={engineersQuery.data?.items ?? []}
          csrfToken={csrfToken}
          onClose={() => setDirectoryTarget(null)}
          onSaved={async () => {
            setDirectoryTarget(null);
            await queryClient.invalidateQueries({ queryKey: queryKeys.objects.all });
          }}
        />
      ) : null}
      {linkTarget ? (
        <LinkEngineerDialog
          object={linkTarget}
          engineers={engineersQuery.data?.items ?? []}
          csrfToken={csrfToken}
          onClose={() => setLinkTarget(null)}
          onSaved={async () => {
            setLinkTarget(null);
            await queryClient.invalidateQueries({ queryKey: queryKeys.objects.list(query) });
          }}
        />
      ) : null}
    </div>
  );
}

function ObjectsTable({
  data,
  canManageLinks,
  canEdit,
  stickyTop,
  toolbarHeight,
  onAssign,
  onDirectoryLink,
  onEdit,
}: {
  data: ObjectsDirectoryResponse;
  canManageLinks: boolean;
  canEdit: boolean;
  stickyTop: number;
  toolbarHeight: number;
  onAssign: (item: ObjectsDirectoryResponse['items'][number]) => void;
  onDirectoryLink: (item: ObjectsDirectoryResponse['items'][number]) => void;
  onEdit: (item: ObjectsDirectoryResponse['items'][number]) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLTableSectionElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!node) {
      return;
    }
    const apply = () => setContainerWidth(node.clientWidth);
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const head = headRef.current;
    const wrap = scrollRef.current;
    if (!head || !wrap) {
      return;
    }
    let frame = 0;
    let applied = -1;
    const pin = () => {
      frame = 0;
      const cells = [...head.querySelectorAll('th')];
      if (wrap.getClientRects().length === 0) {
        applied = 0;
        for (const cell of cells) {
          cell.style.transform = '';
        }
        return;
      }
      const stickyLine = stickyTop + toolbarHeight;
      const layoutTop = head.getBoundingClientRect().top;
      const maxShift = Math.max(
        0,
        wrap.getBoundingClientRect().bottom - stickyLine - head.offsetHeight,
      );
      const next = Math.min(Math.max(0, stickyLine - layoutTop), maxShift);
      if (Math.abs(next - applied) < 0.5) {
        return;
      }
      applied = next;
      const transform = next > 0.5 ? `translateY(${next}px)` : '';
      for (const cell of cells) {
        cell.style.transform = transform;
      }
    };
    const schedule = () => {
      if (frame === 0) {
        frame = window.requestAnimationFrame(pin);
      }
    };
    pin();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(wrap);
    const toolbar = document.querySelector('[data-slot="objects-toolbar"]');
    if (toolbar) {
      observer.observe(toolbar);
    }
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      observer.disconnect();
      if (frame !== 0) {
        window.cancelAnimationFrame(frame);
      }
    };
  }, [stickyTop, toolbarHeight, containerWidth, canEdit, data.items.length]);
  const columns = objectTableColumns(containerWidth, canEdit);
  const headerClass =
    'relative z-20 border-b bg-card px-3 py-2 align-bottom leading-snug shadow-[0_1px_0_0_var(--border)]';
  const dataCellClass =
    'px-3 py-3 transition-colors duration-150 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted/80';
  return (
    <div
      ref={scrollRef}
      data-slot="objects-table-scroll"
      className="min-w-0 max-w-full overflow-x-auto overflow-y-clip overscroll-x-contain rounded-md border bg-card"
    >
      <table
        className="text-sm"
        style={{
          tableLayout: 'fixed',
          width: columns.scrolls ? columns.tableWidth : '100%',
          minWidth: columns.tableWidth,
        }}
      >
        <colgroup>
          <col style={{ width: columns.name }} />
          <col style={{ width: columns.address }} />
          <col style={{ width: columns.commissioned }} />
          <col style={{ width: columns.warranty }} />
          <col style={{ width: columns.engineers }} />
          {canEdit ? <col style={{ width: columns.actions }} /> : null}
        </colgroup>
        <thead ref={headRef} className="text-left text-[12px] font-medium text-muted-foreground">
          <tr>
            <th className={headerClass}>Объект</th>
            <th className={headerClass}>Адрес</th>
            <th className={`${headerClass} whitespace-normal`}>Дата приёмки в эксплуатацию</th>
            <th className={`${headerClass} whitespace-normal`}>
              Дата завершения гарантийного срока
            </th>
            <th className={headerClass}>Ответственный инженер</th>
            {canEdit ? <th className={headerClass}>Действия</th> : null}
          </tr>
        </thead>
        <tbody>
          {data.items.map((item) => (
            <tr key={item.id} className="border-b align-top has-[:focus-visible]:bg-muted/40">
              <td className={`${dataCellClass} font-medium wrap-break-word`}>
                <span className="inline-flex flex-wrap items-center gap-2">
                  {item.name}
                  {item.active === false ? <Badge variant="outline">Неактивен</Badge> : null}
                </span>
              </td>
              <td
                className={`${dataCellClass} whitespace-normal wrap-break-word text-muted-foreground`}
              >
                {emptyDash(item.address)}
              </td>
              <td className={`${dataCellClass} whitespace-nowrap tabular-nums`}>
                {formatCalendarDate(item.commissionedAt)}
              </td>
              <td className={`${dataCellClass} whitespace-nowrap tabular-nums`}>
                {formatCalendarDate(item.warrantyEndsAt)}
              </td>
              <td className={dataCellClass}>
                <ResponsibleCell
                  engineers={item.responsibleEngineers}
                  directoryEngineer={item.responsibleEngineer}
                  canManageLinks={canManageLinks}
                  onAssign={() => onAssign(item)}
                  onDirectoryLink={() => onDirectoryLink(item)}
                />
              </td>
              {canEdit ? (
                <td className={`${dataCellClass} whitespace-nowrap`}>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className={STICKY_SCROLL_MARGIN}
                    onClick={() => onEdit(item)}
                  >
                    Редактировать
                  </Button>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ObjectsCards({
  data,
  canManageLinks,
  canEdit,
  onAssign,
  onDirectoryLink,
  onEdit,
}: {
  data: ObjectsDirectoryResponse;
  canManageLinks: boolean;
  canEdit: boolean;
  onAssign: (item: ObjectsDirectoryResponse['items'][number]) => void;
  onDirectoryLink: (item: ObjectsDirectoryResponse['items'][number]) => void;
  onEdit: (item: ObjectsDirectoryResponse['items'][number]) => void;
}) {
  return (
    <ul className="grid gap-3">
      {data.items.map((item) => (
        <li key={item.id}>
          <Card className="shadow-none">
            <CardContent className="grid gap-2 p-4">
              <h2 className="text-base font-semibold wrap-break-word">
                {item.name}
                {item.active === false ? (
                  <Badge variant="outline" className="ml-2 align-middle">
                    Неактивен
                  </Badge>
                ) : null}
              </h2>
              <p className="text-sm whitespace-normal wrap-break-word">{emptyDash(item.address)}</p>
              <p className="text-sm">
                Принят в эксплуатацию: {formatCalendarDate(item.commissionedAt)}
              </p>
              <p className="text-sm">Гарантия до: {formatCalendarDate(item.warrantyEndsAt)}</p>
              <ResponsibleCell
                engineers={item.responsibleEngineers}
                directoryEngineer={item.responsibleEngineer}
                canManageLinks={canManageLinks}
                onAssign={() => onAssign(item)}
                onDirectoryLink={() => onDirectoryLink(item)}
              />
              {canEdit ? (
                <Button
                  type="button"
                  variant="outline"
                  className={STICKY_SCROLL_MARGIN}
                  onClick={() => onEdit(item)}
                >
                  Редактировать
                </Button>
              ) : null}
            </CardContent>
          </Card>
        </li>
      ))}
    </ul>
  );
}

function ResponsibleCell({
  engineers,
  directoryEngineer,
  canManageLinks,
  onAssign,
  onDirectoryLink,
}: {
  engineers: ObjectsDirectoryResponse['items'][number]['responsibleEngineers'];
  directoryEngineer: ObjectsDirectoryResponse['items'][number]['responsibleEngineer'];
  canManageLinks: boolean;
  onAssign: () => void;
  onDirectoryLink: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const linked = engineers.filter((engineer) => engineer.linked);
  const visible = expanded ? linked : linked.slice(0, 3);
  const unmatched =
    linked.length === 0 && directoryEngineer && !directoryEngineer.linked
      ? directoryEngineer
      : null;
  const unmatchedNotice = unmatched ? responsibleEngineerNotice(unmatched) : null;
  return (
    <div className="grid min-w-0 gap-1">
      {linked.length > 0 ? (
        <ul className="flex flex-wrap gap-1">
          {visible.map((engineer) => (
            <li key={engineer.id}>
              <span
                className="inline-flex max-w-full whitespace-nowrap rounded-full border px-2 py-0.5 text-sm"
                title={engineer.fullName}
              >
                <PersonName
                  lastName={engineer.lastName}
                  firstName={engineer.firstName}
                  middleName={engineer.middleName}
                  fullName={engineer.fullName}
                />
              </span>
            </li>
          ))}
        </ul>
      ) : unmatched ? (
        <p className="flex min-w-0 items-baseline gap-x-1">
          <span className="shrink-0">Ответственный:</span>
          <PersonName fullName={unmatched.fullName} />
        </p>
      ) : (
        <span>Ответственные инженеры не назначены</span>
      )}
      {unmatchedNotice ? (
        <p className="text-[12px] text-muted-foreground">{unmatchedNotice}</p>
      ) : null}
      {linked.length > 3 ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={`w-fit ${STICKY_SCROLL_MARGIN}`}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? 'Свернуть' : `Ещё ${linked.length - 3}`}
        </Button>
      ) : null}
      {canManageLinks ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={`w-fit ${STICKY_SCROLL_MARGIN}`}
          onClick={unmatched ? onDirectoryLink : onAssign}
        >
          {unmatched ? 'Связать' : linked.length > 0 ? 'Изменить привязку' : 'Назначить'}
        </Button>
      ) : null}
    </div>
  );
}

function DirectoryLinkDialog({
  object,
  engineers,
  csrfToken,
  onClose,
  onSaved,
}: {
  object: ObjectsDirectoryResponse['items'][number];
  engineers: Array<{
    id: string;
    lastName?: string;
    firstName?: string;
    middleName?: string | null;
    fullName: string;
  }>;
  csrfToken: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const currentId = object.responsibleEngineer?.linked ? object.responsibleEngineer.id : '';
  const [userId, setUserId] = useState(currentId || engineers[0]?.id || '');
  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Ответственный инженер</DialogTitle>
        </DialogHeader>
        <DirectoryCombobox
          label="Учётная запись инженера"
          options={engineers.map((item) => personOption(item))}
          value={userId}
          onChange={setUserId}
          emptyText="Нет активных ответственных инженеров"
        />
        <DialogFooter className="flex-col gap-2 sm:flex-row">
          <Button type="button" variant="outline" onClick={onClose}>
            Отмена
          </Button>
          <Button
            type="button"
            disabled={!userId}
            onClick={() => {
              void (async () => {
                try {
                  await linkObjectResponsibleEngineer(object.id, userId, csrfToken);
                  toast.success('Привязка сохранена');
                  await onSaved();
                } catch (error) {
                  toast.error(error instanceof ApiError ? error.message : 'Ошибка');
                }
              })();
            }}
          >
            Сохранить
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LinkEngineerDialog({
  object,
  engineers,
  csrfToken,
  onClose,
  onSaved,
}: {
  object: ObjectsDirectoryResponse['items'][number];
  engineers: Array<{
    id: string;
    lastName?: string;
    firstName?: string;
    middleName?: string | null;
    fullName: string;
  }>;
  csrfToken: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const currentIds = object.responsibleEngineers
    .filter((engineer) => engineer.linked)
    .map((engineer) => engineer.id);
  const [userIds, setUserIds] = useState(currentIds);
  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Ответственные инженеры</DialogTitle>
        </DialogHeader>
        <DirectoryCombobox
          label="Ответственные инженеры"
          options={engineers.map((item) => personOption(item))}
          values={userIds}
          onValuesChange={setUserIds}
          emptyText="Нет активных ответственных инженеров"
        />
        <DialogFooter className="flex-col gap-2 sm:flex-row">
          <Button type="button" variant="outline" onClick={onClose}>
            Отмена
          </Button>
          <Button
            type="button"
            onClick={() => {
              void (async () => {
                try {
                  await linkObjectResponsibleEngineer(object.id, userIds, csrfToken);
                  toast.success('Привязка сохранена');
                  await onSaved();
                } catch (error) {
                  toast.error(error instanceof ApiError ? error.message : 'Ошибка');
                }
              })();
            }}
          >
            Сохранить
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CreateObjectDialog({
  csrfToken,
  engineers,
  canRegisterEngineer,
  onClose,
  onSaved,
}: {
  csrfToken: string;
  engineers: Array<{
    id: string;
    lastName?: string;
    firstName?: string;
    middleName?: string | null;
    fullName: string;
  }>;
  canRegisterEngineer: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [commissionedAt, setCommissionedAt] = useState('');
  const [warrantyEndsAt, setWarrantyEndsAt] = useState('');
  const [engineerIds, setEngineerIds] = useState<string[]>([]);
  const [engineerName, setEngineerName] = useState('');
  const [engineerOptions, setEngineerOptions] = useState(engineers);
  const [pending, setPending] = useState(false);
  const [quickCreate, setQuickCreate] = useState<DirectoryQuickCreateRequest | null>(null);
  return (
    <>
      <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Добавить объект</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void (async () => {
                if (pending) {
                  return;
                }
                setPending(true);
                try {
                  await createPropertyObject(csrfToken, {
                    name,
                    address: address.trim() ? address : null,
                    commissionedAt: commissionedAt || null,
                    warrantyEndsAt: warrantyEndsAt || null,
                    responsibleEngineerIds: engineerIds,
                    responsibleEngineerName:
                      engineerIds.length === 0 && engineerName.trim() ? engineerName : null,
                  });
                  toast.success('Объект создан');
                  await onSaved();
                } catch (error) {
                  toast.error(
                    error instanceof ApiError ? error.message : 'Не удалось создать объект',
                  );
                } finally {
                  setPending(false);
                }
              })();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="object-name">Название объекта</Label>
              <Input
                id="object-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                className="min-h-11"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="object-address">Адрес</Label>
              <Input
                id="object-address"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                className="min-h-11"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="object-commissioned">Дата приёмки в эксплуатацию</Label>
              <Input
                id="object-commissioned"
                type="date"
                value={commissionedAt}
                onChange={(event) => setCommissionedAt(event.target.value)}
                className="min-h-11"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="object-warranty">Дата окончания гарантии</Label>
              <Input
                id="object-warranty"
                type="date"
                value={warrantyEndsAt}
                onChange={(event) => setWarrantyEndsAt(event.target.value)}
                className="min-h-11"
              />
            </div>
            <DirectoryCombobox
              label="Ответственные инженеры"
              options={engineerOptions.map((item) => personOption(item))}
              values={engineerIds}
              onValuesChange={setEngineerIds}
              emptyText="Нет активных ответственных инженеров"
              addLabel={
                canRegisterEngineer ? 'Зарегистрировать ответственного инженера' : undefined
              }
              onAdd={
                canRegisterEngineer
                  ? (query) => setQuickCreate({ kind: 'responsible-engineer', query })
                  : undefined
              }
            />
            {engineerIds.length === 0 ? (
              <div className="grid gap-1.5">
                <Label htmlFor="object-engineer-name">ФИО ответственного</Label>
                <Input
                  id="object-engineer-name"
                  value={engineerName}
                  onChange={(event) => setEngineerName(event.target.value)}
                  placeholder="Василевич М.В."
                  className="min-h-11"
                />
              </div>
            ) : null}
            <DialogFooter className="flex-col gap-2 sm:flex-row">
              <Button type="button" variant="outline" onClick={onClose}>
                Отмена
              </Button>
              <Button type="submit" disabled={pending || !name.trim()}>
                {pending ? 'Создание…' : 'Создать'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <DirectoryCreateDialogs
        csrfToken={csrfToken}
        request={quickCreate}
        onClose={() => setQuickCreate(null)}
        onCreated={(kind, created) => {
          if (kind !== 'responsible-engineer') {
            return;
          }
          setEngineerOptions((current) =>
            current.some((item) => item.id === created.id)
              ? current
              : [...current, { id: created.id, fullName: created.label }],
          );
          setEngineerIds((current) =>
            current.includes(created.id) ? current : [...current, created.id],
          );
        }}
      />
    </>
  );
}
