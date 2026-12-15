'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  canViewProposalGroupBC,
  displayActNumber,
  displayObjectName,
  canViewHistory,
  canViewActChat,
  canUploadCategory,
  canStartAct,
  hasCapability,
  importedDescriptionLabel,
  isStartableActStatus,
  canResolveImportedEngineer,
  formatPersonShort,
  actCompletionSummary,
  defectNextStep,
} from '@sgr-registry/domain';
import type { SafeUserProfile } from '@sgr-registry/contracts';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { DeadlineBadge, StatusBadge } from '@/components/status-badge';
import { ErrorState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { UserAvatar } from '@/components/user-avatar';
import { PersonName } from '@/components/person-name';
import { fetchActDetail } from '../../../lib/registry-api';
import { commandFetch } from '../../../lib/command-api';
import { formatCalendarDate, formatTimestamp } from '../../../lib/registry-url';
import { queryKeys } from '../../../lib/query-keys';
import { ActHistory, ActOperations } from './act-operations';
import { ActDiscussion } from './act-discussion';
import { AttachmentsPanel } from '@/components/attachments-panel';
import { ProposalValue, proposalSlotOf } from '@/components/proposal-value';
import { cn } from '@/lib/utils';

export function ActDetailView({ actId, user }: { actId: string; user: SafeUserProfile }) {
  const params = useSearchParams();
  const highlighted = params.get('defect');
  const requestedTab = params.get('tab');
  const backQuery = (() => {
    const copy = new URLSearchParams(params.toString());
    copy.delete('defect');
    copy.delete('tab');
    const encoded = copy.toString();
    return encoded ? `/registry?${encoded}` : '/registry';
  })();
  const detailQuery = useQuery({
    queryKey: queryKeys.act(actId),
    queryFn: () => fetchActDetail(actId),
    retry: false,
  });
  const showChat = canViewActChat(user.role) && (detailQuery.data?.viewerMayMutateAct ?? true);
  const [tab, setTab] = useState(() =>
    requestedTab === 'discussion' && showChat ? 'discussion' : 'defects',
  );

  useEffect(() => {
    if (requestedTab === 'discussion' && showChat) {
      setTab('discussion');
    }
  }, [requestedTab, showChat]);

  useEffect(() => {
    if (tab !== 'discussion' || !detailQuery.data) {
      return;
    }
    document.getElementById('act-discussion')?.scrollIntoView({ block: 'start' });
  }, [tab, detailQuery.data?.id]);

  if (detailQuery.isLoading) {
    return (
      <div className="grid gap-4" aria-busy="true">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <ErrorState title="Запись не найдена" description="Документ недоступен или не существует." />
    );
  }

  const act = detailQuery.data;
  const showBC = canViewProposalGroupBC(user.role);
  const showHistory = canViewHistory(user.role) && act.viewerMayMutateAct;
  const showFiles = act.viewerMayMutateAct;
  const completion = actCompletionSummary({
    actStatus: act.status,
    closureMethod: act.closureMethod,
    defectStatuses: act.defectItems.map((item) => item.status),
  });
  const nextStepFor = (item: (typeof act.defectItems)[number]) =>
    defectNextStep({
      actStatus: act.status,
      defectStatus: item.status,
      hasLiableOrganization: item.liableOrganizations.length > 0,
      canSubmit: hasCapability(user.role, 'SUBMIT_DEFECT_FOR_INSPECTION'),
      canAcceptOrReject:
        hasCapability(user.role, 'ACCEPT_DEFECT_REPAIR') ||
        hasCapability(user.role, 'REJECT_DEFECT_REPAIR'),
      canComplete: hasCapability(user.role, 'COMPLETE_DEFECT'),
      canStart: canStartAct(user.role),
    });

  return (
    <article className="act-detail grid min-w-0 max-w-full gap-4">
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink href={backQuery}>Реестр</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>
              Акт{' '}
              {displayActNumber({
                officialNumber: act.officialNumber,
                sourceActNumberRaw: act.legacyImport?.sourceActNumberRaw,
              })}
            </BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <Button asChild variant="ghost" className="-ml-2 mb-2">
            <Link href={backQuery}>
              <ArrowLeft data-icon="inline-start" />
              Назад к реестру
            </Link>
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold">
              Акт{' '}
              {displayActNumber({
                officialNumber: act.officialNumber,
                sourceActNumberRaw: act.legacyImport?.sourceActNumberRaw,
              })}
            </h1>
            <Badge variant="secondary">{act.formLabel}</Badge>
            {act.fillLabel ? <Badge variant="outline">Заполнение: {act.fillLabel}</Badge> : null}
            <StatusBadge status={act.status} label={act.statusLabel} />
            {act.closureMethod === 'WITHOUT_INSPECTION' ? (
              <Badge className="border-transparent bg-amber-100 text-amber-950">
                Закрыт без проверки
              </Badge>
            ) : null}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {displayObjectName(act.objectName)} · {blankLabel(act.customerName, act.draft)}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            Сохранено {formatTimestamp(act.updatedAt)}
          </p>
          {isStartableActStatus(act.status) ? (
            <p className="mt-2 text-sm text-muted-foreground">
              {act.status === 'IMPORTED_UNSPECIFIED'
                ? 'Статус в исходном реестре не указан.'
                : 'Работа по акту ещё не начата.'}
              {canStartAct(user.role)
                ? ' Нажмите «Взять в работу», чтобы перевести акт в статус «В работе».'
                : ''}
            </p>
          ) : null}
          {completion.progress ? <p className="mt-2 text-sm">{completion.progress}</p> : null}
          {completion.hint ? (
            <p className="mt-1 text-sm text-muted-foreground">{completion.hint}</p>
          ) : null}
        </div>
        <ActOperations act={act} user={user} />
      </div>
      {act.closureRequest?.status === 'PENDING' ? (
        <Card className="border-amber-300 bg-amber-50 shadow-none">
          <CardHeader>
            <CardTitle className="text-lg">Ожидает согласования закрытия без проверки</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 text-sm">
            <p>Запросил закрытие: {act.closureRequest.requestedByName}</p>
            <p>Время запроса: {formatTimestamp(act.closureRequest.requestedAt)}</p>
            <p>Причина: {act.closureRequest.reason}</p>
            <p>
              Согласующие:{' '}
              {act.closureRequest.approverNames.length > 0
                ? act.closureRequest.approverNames.join(', ')
                : '—'}
            </p>
            <p>{act.closureRequest.routeLabel}</p>
          </CardContent>
        </Card>
      ) : null}
      {act.closureRequest?.status === 'REJECTED' && act.closureMethod == null ? (
        <Card className="shadow-none">
          <CardHeader>
            <CardTitle className="text-lg">В закрытии без проверки отказано</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 text-sm">
            <p>Решение принял: {act.closureRequest.decidedByName ?? '—'}</p>
            <p>
              Дата:{' '}
              {act.closureRequest.decidedAt ? formatTimestamp(act.closureRequest.decidedAt) : '—'}
            </p>
            <p>Причина: {act.closureRequest.decisionReason ?? '—'}</p>
          </CardContent>
        </Card>
      ) : null}
      {act.closureMethod === 'WITHOUT_INSPECTION' ? (
        <Card className="border-amber-300 bg-amber-50 shadow-none">
          <CardHeader>
            <CardTitle className="text-lg">Закрыт без проверки</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 text-sm">
            {act.closureRequest?.status === 'APPROVED' ? (
              <>
                <p>Акт закрыт без проверки</p>
                <p>Запросил закрытие: {act.closureRequest.requestedByName}</p>
                <p>Согласовал закрытие: {act.closureRequest.decidedByName ?? '—'}</p>
                <p>Дата запроса: {formatTimestamp(act.closureRequest.requestedAt)}</p>
                <p>
                  Дата и время закрытия:{' '}
                  {act.closedWithoutInspectionAt
                    ? formatTimestamp(act.closedWithoutInspectionAt)
                    : '—'}
                </p>
                <p>Причина: {act.closureRequest.reason}</p>
              </>
            ) : (
              <>
                <p>Акт закрыт без проверки</p>
                <p>Закрыл: {act.closedWithoutInspectionByName ?? '—'}</p>
                <p>
                  Дата и время закрытия:{' '}
                  {act.closedWithoutInspectionAt
                    ? formatTimestamp(act.closedWithoutInspectionAt)
                    : '—'}
                </p>
                <p>Причина: {act.closureReason ?? '—'}</p>
              </>
            )}
          </CardContent>
        </Card>
      ) : null}
      <Card className="shadow-none">
        <CardHeader>
          <CardTitle className="text-lg">Данные акта</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Meta
            label="Дата акта"
            value={act.issuedOn ? formatCalendarDate(act.issuedOn) : 'Не указана'}
          />
          <Meta label="Объект" value={displayObjectName(act.objectName)} />
          <Meta label="Адрес" value={blankLabel(act.objectAddress, act.draft)} />
          <Meta label="Заказчик" value={blankLabel(act.customerName, act.draft)} />
          <Meta
            label="Инженер, заполняющий акт"
            value={
              act.fillingEngineer ? (
                <PersonName
                  lastName={act.fillingEngineer.lastName}
                  firstName={act.fillingEngineer.firstName}
                  middleName={act.fillingEngineer.middleName}
                  fullName={act.fillingEngineer.fullName}
                />
              ) : (
                blankLabel(null, act.draft)
              )
            }
          />
          <Meta label="Дата ввода" value={formatCalendarDate(act.commissionedAt)} />
          <Meta label="Окончание гарантии" value={formatCalendarDate(act.warrantyEndsAt)} />
          <Meta label="Создан" value={formatTimestamp(act.createdAt)} />
          {act.startedAt ? (
            <Meta
              label="Взят в работу"
              value={
                <span className="inline-flex min-w-0 max-w-full flex-wrap items-baseline gap-x-1">
                  {act.startedBy ? (
                    <PersonName
                      lastName={act.startedBy.lastName}
                      firstName={act.startedBy.firstName}
                      middleName={act.startedBy.middleName}
                      fullName={act.startedBy.fullName}
                    />
                  ) : (
                    '—'
                  )}
                  <span className="shrink-0">· {formatTimestamp(act.startedAt)}</span>
                </span>
              }
            />
          ) : null}
          {act.cancelledAt ? (
            <Meta
              label="Аннулирован"
              value={`${formatTimestamp(act.cancelledAt)}${act.cancellationReason ? ` · ${act.cancellationReason}` : ''}`}
            />
          ) : null}
        </CardContent>
      </Card>
      {act.legacyImport ? (
        <Card className="shadow-none" data-slot="legacy-import-source">
          <CardHeader>
            <CardTitle className="text-lg">Источник: импортированный реестр</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Meta label="Исходный номер акта" value={act.legacyImport.sourceActNumberRaw ?? '—'} />
            <Meta label="Исходный статус" value={act.legacyImport.sourceStatusRaw ?? '—'} />
            <Meta
              label="Исходный срок"
              value={act.legacyImport.sourceDeadlineRaws.join('; ') || '—'}
            />
            <Meta label="Строки Excel" value={act.legacyImport.sourceRows.join(', ') || '—'} />
            <Meta label="Дата импорта" value={formatTimestamp(act.legacyImport.importedAt)} />
          </CardContent>
        </Card>
      ) : null}
      {showFiles ? (
        <AttachmentsPanel
          title="Вложения акта"
          listPath={`/api/acts/${act.id}/attachments`}
          uploadPath={`/api/acts/${act.id}/attachments`}
          categories={['ACT_DOCUMENT', 'ACT_SCAN', 'OTHER']}
          canUpload={canUploadCategory(user.role, 'ACT', 'ACT_DOCUMENT')}
          csrfToken={user.csrfToken}
          uploadLabel="Добавить файлы"
          emptyLabel="Вложения отсутствуют"
        />
      ) : null}
      <Tabs value={tab} onValueChange={setTab} className="min-w-0 max-w-full">
        <TabsList className="h-auto min-h-8 w-full max-w-full flex-wrap justify-start">
          <TabsTrigger value="defects">Дефекты</TabsTrigger>
          {showChat ? <TabsTrigger value="discussion">Обсуждение</TabsTrigger> : null}
          {showHistory ? <TabsTrigger value="history">История изменений</TabsTrigger> : null}
        </TabsList>
        <TabsContent
          value="defects"
          className="mt-4 grid flex-none gap-3 data-[state=inactive]:hidden"
        >
          {act.defectItems.map((item) => (
            <Card
              key={item.id}
              className={cn(
                'act-item shadow-none',
                item.id === highlighted && 'act-item--current ring-2 ring-ring',
              )}
            >
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
                <div className="grid gap-1">
                  <CardTitle className="text-base">
                    {item.location?.trim() ? item.location : 'Не указано'}
                  </CardTitle>
                  <p className="text-sm text-muted-foreground">
                    {item.defectTypeName ?? 'Вид не указан'}
                  </p>
                  <p className="text-sm">
                    {item.claimDetails?.trim() ? item.claimDetails : 'Не указано'}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <StatusBadge status={item.status} label={item.statusLabel} />
                  {item.closureMethod === 'WITHOUT_INSPECTION' ? (
                    <Badge className="border-transparent bg-amber-100 text-amber-950">
                      Без проверки
                    </Badge>
                  ) : null}
                  <DeadlineBadge state={item.deadlineState} label={item.deadlineStateLabel} />
                </div>
              </CardHeader>
              <CardContent className="grid gap-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <Meta
                    label="Срок устранения"
                    value={
                      item.plannedDeadline
                        ? formatCalendarDate(item.plannedDeadline)
                        : 'Срок не установлен'
                    }
                  />
                  {item.daysRemainingLabel ? (
                    <Meta label="До срока" value={item.daysRemainingLabel} />
                  ) : null}
                  {item.deadlineNotice ? (
                    <p className="text-sm text-muted-foreground sm:col-span-2">
                      {item.deadlineNotice}
                    </p>
                  ) : null}
                  {item.sourceDeadlineRaw ? (
                    <Meta label="Исходный срок" value={item.sourceDeadlineRaw} />
                  ) : null}
                  <Meta label="Срок по претензии" value={formatCalendarDate(item.claimDeadline)} />
                  <Meta
                    label="Эффективный срок"
                    value={`${formatCalendarDate(item.effectiveDeadline)} · ${item.deadlineStateLabel}`}
                  />
                  <Meta
                    label="Срок третьей стороны"
                    value={formatCalendarDate(item.thirdPartyDeadline)}
                  />
                  <Meta label="Дата готовности" value={formatTimestamp(item.readyAt)} />
                  <Meta
                    label="Подрядная организация"
                    value={
                      item.liableOrganizations
                        .map((organization) => organization.name)
                        .join(', ') || '—'
                    }
                  />
                  <Meta
                    label="Предложение А"
                    value={<ProposalValue proposal={item.proposalA} layout="block" />}
                  />
                  {showBC ? (
                    <>
                      <Meta
                        label="Предложение B"
                        value={
                          <ProposalValue
                            proposal={proposalSlotOf(item.proposalsBC, 'B')}
                            layout="block"
                          />
                        }
                      />
                      <Meta
                        label="Предложение C"
                        value={
                          <ProposalValue
                            proposal={proposalSlotOf(item.proposalsBC, 'C')}
                            layout="block"
                          />
                        }
                      />
                    </>
                  ) : null}
                </div>
                <Collapsible>
                  <CollapsibleTrigger className="group inline-flex min-h-11 items-center gap-1 rounded-md px-1 text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                    <ChevronRight className="size-4 transition-transform group-data-[state=open]:rotate-90" />
                    Проверка устранения
                  </CollapsibleTrigger>
                  <CollapsibleContent className="grid gap-3 pt-1 sm:grid-cols-2 lg:grid-cols-3">
                    <Meta
                      label="Передан на проверку"
                      value={
                        item.submittedForInspectionAt
                          ? `${formatTimestamp(item.submittedForInspectionAt)}${item.submittedByName ? ` · ${item.submittedByName}` : ''}`
                          : '—'
                      }
                    />
                    <Meta label="Комментарий подрядчика" value={item.submissionComment ?? '—'} />
                    <Meta
                      label="Последнее отклонение"
                      value={
                        item.rejectedAt
                          ? `${formatTimestamp(item.rejectedAt)}${item.rejectedByName ? ` · ${item.rejectedByName}` : ''}`
                          : '—'
                      }
                    />
                    <Meta label="Причина отклонения" value={item.rejectionReason ?? '—'} />
                    <Meta
                      label="Устранение принято"
                      value={
                        item.acceptedAt
                          ? `${formatTimestamp(item.acceptedAt)}${item.acceptedByName ? ` · ${item.acceptedByName}` : ''}`
                          : '—'
                      }
                    />
                  </CollapsibleContent>
                </Collapsible>
                {item.notes ? <p className="text-sm">Примечания: {item.notes}</p> : null}
                {!item.claimDetails && act.legacyImport ? (
                  <p className="text-sm text-muted-foreground">{importedDescriptionLabel(null)}</p>
                ) : null}
                {showFiles ? (
                  <AttachmentsPanel
                    title="Файлы и фотографии"
                    listPath={`/api/defects/${item.id}/attachments`}
                    uploadPath={`/api/defects/${item.id}/attachments`}
                    categories={
                      user.role === 'CONTRACTOR_ENGINEER'
                        ? ['THIRD_PARTY_DOCUMENT', 'REPAIR_EVIDENCE']
                        : user.role === 'RESPONSIBLE_ENGINEER'
                          ? ['DEFECT_PHOTO', 'OTHER']
                          : [
                              'DEFECT_PHOTO',
                              'CLAIM_DOCUMENT',
                              'THIRD_PARTY_DOCUMENT',
                              'REPAIR_EVIDENCE',
                              'OTHER',
                            ]
                    }
                    canUpload={(
                      ['DEFECT_PHOTO', 'CLAIM_DOCUMENT', 'THIRD_PARTY_DOCUMENT', 'OTHER'] as const
                    ).some((category) => canUploadCategory(user.role, 'DEFECT_ITEM', category))}
                    csrfToken={user.csrfToken}
                    compact
                  />
                ) : null}
                {showFiles && item.proposalA?.id ? (
                  <AttachmentsPanel
                    title="Документы предложения A"
                    listPath={`/api/proposals/${item.proposalA.id}/attachments`}
                    uploadPath={`/api/proposals/${item.proposalA.id}/attachments`}
                    categories={['PROPOSAL_DOCUMENT']}
                    canUpload={canUploadCategory(user.role, 'PROPOSAL', 'PROPOSAL_DOCUMENT')}
                    csrfToken={user.csrfToken}
                    compact
                  />
                ) : null}
                {showFiles && showBC
                  ? item.proposalsBC?.map((proposal) =>
                      proposal.id ? (
                        <AttachmentsPanel
                          key={proposal.id}
                          title={`Документы предложения ${proposal.slot}`}
                          listPath={`/api/proposals/${proposal.id}/attachments`}
                          uploadPath={`/api/proposals/${proposal.id}/attachments`}
                          categories={['PROPOSAL_DOCUMENT']}
                          canUpload={canUploadCategory(user.role, 'PROPOSAL', 'PROPOSAL_DOCUMENT')}
                          csrfToken={user.csrfToken}
                          compact
                        />
                      ) : null,
                    )
                  : null}
                <div className="flex flex-wrap items-center gap-2">
                  {item.responsibleEngineers.map((entry, index) => {
                    const key = `${entry.id ?? entry.referenceId ?? entry.fullName}-${index}`;
                    const name = (
                      <PersonName
                        lastName={entry.lastName}
                        firstName={entry.firstName}
                        middleName={entry.middleName}
                        fullName={entry.fullName}
                        unmatched={entry.unmatched}
                        sourceNameRaw={entry.sourceNameRaw}
                        className="min-w-0"
                      />
                    );
                    const resolveButton =
                      entry.unmatched &&
                      entry.referenceId &&
                      canResolveImportedEngineer(user.role) ? (
                        <ResolveImportedEngineerButton
                          referenceId={entry.referenceId}
                          sourceNameRaw={entry.sourceNameRaw ?? entry.fullName}
                          csrfToken={user.csrfToken}
                          actId={act.id}
                        />
                      ) : null;
                    if (entry.unmatched) {
                      return (
                        <div
                          key={key}
                          className="flex min-h-11 min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border bg-background px-3 py-2"
                        >
                          {name}
                          {resolveButton}
                        </div>
                      );
                    }
                    return (
                      <Badge
                        key={key}
                        variant="secondary"
                        className="h-auto min-h-6 max-w-full items-center gap-1.5 overflow-hidden py-0.5 pr-2"
                      >
                        <UserAvatar name={entry.fullName} size="sm" />
                        {name}
                      </Badge>
                    );
                  })}
                  {item.liableOrganizations.map((entry) => (
                    <Badge key={entry.id} variant="outline">
                      {entry.name}
                    </Badge>
                  ))}
                </div>
                {showFiles && nextStepFor(item) ? (
                  <p className="text-sm text-muted-foreground">{nextStepFor(item)}</p>
                ) : null}
                <ActOperations act={act} item={item} user={user} />
              </CardContent>
            </Card>
          ))}
        </TabsContent>
        {showChat ? (
          <TabsContent
            value="discussion"
            className="mt-4 min-w-0 flex-none data-[state=inactive]:hidden"
          >
            {tab === 'discussion' ? (
              <ActDiscussion
                actId={act.id}
                csrfToken={user.csrfToken}
                canPost={hasCapability(user.role, 'VIEW_ACT_CHAT')}
              />
            ) : null}
          </TabsContent>
        ) : null}
        {showHistory ? (
          <TabsContent value="history" className="mt-4 flex-none data-[state=inactive]:hidden">
            <ActHistory actId={act.id} />
          </TabsContent>
        ) : null}
      </Tabs>
    </article>
  );
}

function blankLabel(value: string | null | undefined, draft: boolean): string {
  if (value && value.trim()) {
    return value;
  }
  return draft ? 'Не заполнено' : '—';
}

function Meta({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1">
      <span className="text-[13px] text-muted-foreground">{label}</span>
      <span className="text-sm">{value ?? '—'}</span>
    </div>
  );
}

function ResolveImportedEngineerButton({
  referenceId,
  sourceNameRaw,
  csrfToken,
  actId,
}: {
  referenceId: string;
  sourceNameRaw: string;
  csrfToken: string;
  actId: string;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [userId, setUserId] = useState('');
  const [pending, setPending] = useState(false);
  const lookups = useQuery({
    queryKey: queryKeys.lookups,
    queryFn: async () => {
      const response = await fetch('/api/operations/lookups', { credentials: 'include' });
      if (!response.ok) {
        throw new Error('lookups');
      }
      return (await response.json()) as {
        responsibleEngineers: Array<{
          id: string;
          lastName?: string;
          firstName?: string;
          middleName?: string | null;
          fullName: string;
        }>;
      };
    },
    enabled: open,
  });

  async function submit() {
    if (!userId || pending) {
      return;
    }
    setPending(true);
    try {
      await commandFetch(`/api/registry/imported-engineer-references/${referenceId}/resolve`, {
        method: 'POST',
        csrfToken,
        body: { userId },
      });
      toast.success('Инженер сопоставлен');
      setOpen(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.act(actId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.registry.all }),
      ]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось сопоставить инженера');
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="h-8 shrink-0 px-2 whitespace-nowrap"
        onClick={() => setOpen(true)}
      >
        Сопоставить инженера
      </Button>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-lg border bg-card p-4 shadow-lg">
            <h2 className="text-base font-semibold">Сопоставить инженера</h2>
            <p className="mt-1 text-sm text-muted-foreground">{sourceNameRaw}</p>
            <label className="mt-3 grid gap-1.5 text-sm">
              Учётная запись
              <select
                className="h-11 rounded-md border bg-background px-3"
                value={userId}
                onChange={(event) => setUserId(event.target.value)}
                aria-label="Учётная запись инженера"
              >
                <option value="">Выберите</option>
                {(lookups.data?.responsibleEngineers ?? []).map((engineer) => (
                  <option key={engineer.id} value={engineer.id} title={engineer.fullName}>
                    {formatPersonShort(
                      engineer.lastName && engineer.firstName
                        ? {
                            lastName: engineer.lastName,
                            firstName: engineer.firstName,
                            middleName: engineer.middleName ?? null,
                          }
                        : engineer.fullName,
                    )}
                  </option>
                ))}
              </select>
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Отмена
              </Button>
              <Button type="button" disabled={!userId || pending} onClick={() => void submit()}>
                Сопоставить
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
