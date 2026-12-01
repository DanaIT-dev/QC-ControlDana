'use client';

import type {
  ActDetailDefectItem,
  ActDetailResponse,
  SafeUserProfile,
} from '@sgr-registry/contracts';
import {
  AUDIT_ACTION_LABELS,
  canStartAct,
  canViewProposalGroupBC,
  displayActNumber,
  displayObjectName,
  hasCapability,
  isStartableActStatus,
} from '@sgr-registry/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ConflictDialog } from '@/components/conflict-dialog';
import { EmptyState, ErrorState } from '@/components/states';
import { PersonName } from '@/components/person-name';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, commandFetch } from '../../../lib/command-api';
import { engineersForObject, type OperationLookups } from '../../../lib/lookups';
import { historyKey, queryKeys } from '../../../lib/query-keys';
import { DirectoryCombobox } from '@/components/directory-combobox';
import {
  DirectoryCreateDialogs,
  type DirectoryQuickCreateRequest,
} from '@/components/directory-create-dialogs';

export function ActOperations({
  act,
  item,
  user,
}: {
  act: ActDetailResponse;
  item?: ActDetailDefectItem;
  user: SafeUserProfile;
}) {
  const queryClient = useQueryClient();
  const [conflict, setConflict] = useState(false);
  const startingRef = useRef(false);
  const [starting, setStarting] = useState(false);

  async function run(
    path: string,
    method: 'POST' | 'PATCH' | 'PUT',
    body: unknown,
  ): Promise<boolean> {
    try {
      const saved = await commandFetch<{ actStatus?: string }>(path, {
        method,
        csrfToken: user.csrfToken,
        body,
      });
      toast.success(successMessage(path, saved.actStatus));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.act(act.id) }),
        queryClient.invalidateQueries({ queryKey: historyKey(act.id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.registry.all }),
        item
          ? queryClient.invalidateQueries({ queryKey: queryKeys.defectItem(item.id) })
          : Promise.resolve(),
      ]);
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.code === 'STALE_WRITE') {
        setConflict(true);
        return false;
      }
      toast.error(error instanceof ApiError ? error.message : 'Ошибка');
      return false;
    }
  }

  async function refresh() {
    setConflict(false);
    await queryClient.refetchQueries({ queryKey: queryKeys.act(act.id) });
    await queryClient.refetchQueries({ queryKey: historyKey(act.id) });
  }

  if (item && !act.viewerMayMutateAct) {
    return null;
  }

  if (!item && !act.viewerMayMutateAct) {
    return (
      <div className="action-row flex flex-wrap gap-2">
        {act.canRequestClosureWithoutInspection ? (
          <RequestClosureButton
            act={act}
            onSave={(reason) =>
              run(`/api/acts/${act.id}/close-without-inspection/requests`, 'POST', { reason })
            }
          />
        ) : null}
        <ConflictDialog
          open={conflict}
          onRefresh={() => void refresh()}
          onOpenChange={setConflict}
        />
      </div>
    );
  }

  if (!item) {
    return (
      <div className="action-row flex flex-wrap gap-2">
        {canStartAct(user.role) && isStartableActStatus(act.status) ? (
          <Button
            type="button"
            disabled={starting}
            onClick={() => {
              if (startingRef.current) {
                return;
              }
              startingRef.current = true;
              setStarting(true);
              void run(`/api/acts/${act.id}/start`, 'POST', {}).finally(() => {
                startingRef.current = false;
                setStarting(false);
              });
            }}
          >
            Взять в работу
          </Button>
        ) : null}
        {hasCapability(user.role, 'CANCEL_ACT') &&
        act.status !== 'COMPLETED' &&
        act.status !== 'CANCELLED' ? (
          <CancelActButton
            onSave={(reason) =>
              run(`/api/acts/${act.id}/cancel`, 'POST', {
                expectedVersion: act.version,
                reason,
              })
            }
          />
        ) : null}
        {hasCapability(user.role, 'EDIT_ACT_HEADER') ? (
          <HeaderEditor
            act={act}
            onSave={(body) => run(`/api/acts/${act.id}/header`, 'PATCH', body)}
          />
        ) : null}
        {hasCapability(user.role, 'ADD_DEFECT') ? (
          <AddDefectButton
            act={act}
            csrfToken={user.csrfToken}
            onSave={(body) => run(`/api/acts/${act.id}/defects`, 'POST', body)}
          />
        ) : null}
        {act.canDirectCloseWithoutInspection ? (
          <CloseWithoutInspectionButton
            act={act}
            onSave={(reason) =>
              run(`/api/acts/${act.id}/close-without-inspection`, 'POST', {
                expectedVersion: act.version,
                reason,
              })
            }
          />
        ) : null}
        {act.canRequestClosureWithoutInspection ? (
          <RequestClosureButton
            act={act}
            onSave={(reason) =>
              run(`/api/acts/${act.id}/close-without-inspection/requests`, 'POST', { reason })
            }
          />
        ) : null}
        {act.closureRequest?.canDecide ? (
          <DecideClosureButtons
            act={act}
            onDecide={(body) =>
              run(`/api/acts/${act.id}/close-without-inspection/decisions`, 'POST', body)
            }
          />
        ) : null}
        <ConflictDialog
          open={conflict}
          onRefresh={() => void refresh()}
          onOpenChange={setConflict}
        />
      </div>
    );
  }

  return (
    <div className="action-row flex flex-wrap gap-2">
      {hasCapability(user.role, 'EDIT_ASSIGNMENTS') ? (
        <AssignmentEditor
          act={act}
          item={item}
          csrfToken={user.csrfToken}
          onSave={(body) => run(`/api/defects/${item.id}/assignments`, 'PUT', body)}
        />
      ) : null}
      <DeadlineEditor
        item={item}
        user={user}
        onSave={(body) => run(`/api/defects/${item.id}/deadlines`, 'PATCH', body)}
      />
      {hasCapability(user.role, 'EDIT_DEFECT') &&
      item.status === 'IN_PROGRESS' &&
      act.status !== 'COMPLETED' &&
      act.status !== 'CANCELLED' ? (
        <DefectEditor
          act={act}
          item={item}
          csrfToken={user.csrfToken}
          onSave={(body) => run(`/api/defects/${item.id}`, 'PATCH', body)}
        />
      ) : null}
      {hasCapability(user.role, 'SUBMIT_DEFECT_FOR_INSPECTION') &&
      item.status === 'IN_PROGRESS' &&
      item.liableOrganizations.length > 0 &&
      act.status !== 'NEW' &&
      act.status !== 'CANCELLED' ? (
        <ReasonAction
          label="Передать на проверку"
          title="Передать дефект на проверку"
          description="Опишите выполненную работу. Подтверждающие файлы можно приложить в блоке файлов дефекта."
          fieldLabel="Комментарий о выполненной работе"
          confirmLabel="Передать"
          onConfirm={(comment) =>
            void run(`/api/defects/${item.id}/submit-for-inspection`, 'POST', {
              expectedVersion: item.version,
              comment,
            })
          }
        />
      ) : null}
      {hasCapability(user.role, 'ACCEPT_DEFECT_REPAIR') &&
      item.status === 'PENDING_INSPECTION' &&
      act.status !== 'CANCELLED' ? (
        <Button
          type="button"
          onClick={() =>
            void run(`/api/defects/${item.id}/accept-repair`, 'POST', {
              expectedVersion: item.version,
            })
          }
        >
          Принять устранение
        </Button>
      ) : null}
      {hasCapability(user.role, 'REJECT_DEFECT_REPAIR') &&
      item.status === 'PENDING_INSPECTION' &&
      act.status !== 'CANCELLED' ? (
        <ReasonAction
          label="Вернуть на доработку"
          title="Вернуть устранение на доработку"
          description="Укажите, что нужно исправить."
          fieldLabel="Причина возврата"
          confirmLabel="Вернуть"
          onConfirm={(reason) =>
            void run(`/api/defects/${item.id}/reject-repair`, 'POST', {
              expectedVersion: item.version,
              reason,
            })
          }
        />
      ) : null}
      {hasCapability(user.role, 'COMPLETE_DEFECT') &&
      item.status === 'IN_PROGRESS' &&
      item.liableOrganizations.length === 0 &&
      act.status !== 'NEW' &&
      act.status !== 'CANCELLED' ? (
        <Button
          type="button"
          onClick={() =>
            void run(`/api/defects/${item.id}/complete`, 'POST', { expectedVersion: item.version })
          }
        >
          Завершить дефект
        </Button>
      ) : null}
      {hasCapability(user.role, 'REOPEN_DEFECT') &&
      item.status === 'COMPLETED' &&
      act.status !== 'CANCELLED' ? (
        <ReopenDialog
          onConfirm={(reason) =>
            void run(`/api/defects/${item.id}/reopen`, 'POST', {
              expectedVersion: item.version,
              reason,
            })
          }
        />
      ) : null}
      {hasCapability(user.role, 'MANAGE_PROPOSALS') ? (
        <ProposalEditor
          item={item}
          csrfToken={user.csrfToken}
          canViewBC={canViewProposalGroupBC(user.role)}
          onSave={(slot, body) => run(`/api/defects/${item.id}/proposals/${slot}`, 'PUT', body)}
        />
      ) : null}
      <ConflictDialog open={conflict} onRefresh={() => void refresh()} onOpenChange={setConflict} />
    </div>
  );
}

function useOperationLookups() {
  return useQuery({
    queryKey: queryKeys.lookups,
    queryFn: async () => {
      const response = await fetch('/api/operations/lookups', { credentials: 'include' });
      if (!response.ok) {
        throw new Error('lookups');
      }
      return (await response.json()) as OperationLookups;
    },
  });
}

function HeaderEditor({
  act,
  onSave,
}: {
  act: ActDetailResponse;
  onSave: (body: unknown) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [issuedOn, setIssuedOn] = useState(act.issuedOn ?? '');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!open) {
      setIssuedOn(act.issuedOn ?? '');
    }
  }, [act.issuedOn, act.version, open]);

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        Изменить данные акта
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!pending) {
            setOpen(next);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Данные акта</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (pending) {
                return;
              }
              setPending(true);
              void onSave({
                expectedVersion: act.version,
                issuedOn: issuedOn.trim() === '' ? null : issuedOn,
              })
                .then((saved) => {
                  if (saved) {
                    setOpen(false);
                  }
                })
                .finally(() => setPending(false));
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="issued-on">Дата акта</Label>
              <Input
                id="issued-on"
                type="date"
                value={issuedOn}
                onChange={(event) => setIssuedOn(event.target.value)}
              />
            </div>
            <p className="text-sm text-muted-foreground">
              Статус акта, автор и время взятия в работу не изменяются.
            </p>
            <DialogFooter>
              <Button type="submit" disabled={pending}>
                Сохранить
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function DefectEditor({
  item,
  csrfToken,
  onSave,
}: {
  act: ActDetailResponse;
  item: ActDetailDefectItem;
  csrfToken: string;
  onSave: (body: unknown) => void;
}) {
  const lookups = useOperationLookups();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [defectTypeId, setDefectTypeId] = useState(item.defectTypeId ?? '');
  const [workTypeId, setWorkTypeId] = useState(item.workTypeId ?? '');
  const [location, setLocation] = useState(item.location ?? '');
  const [claimDetails, setClaimDetails] = useState(item.claimDetails ?? '');
  const [notes, setNotes] = useState(item.notes ?? '');
  const [quickCreate, setQuickCreate] = useState<DirectoryQuickCreateRequest | null>(null);

  function patchLookups(updater: (current: OperationLookups) => OperationLookups) {
    queryClient.setQueryData(queryKeys.lookups, (current: OperationLookups | undefined) =>
      current ? updater(current) : current,
    );
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          setDefectTypeId(item.defectTypeId ?? '');
          setWorkTypeId(item.workTypeId ?? '');
          setLocation(item.location ?? '');
          setClaimDetails(item.claimDetails ?? '');
          setNotes(item.notes ?? '');
          setOpen(true);
        }}
      >
        Редактировать дефект
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[min(100dvh,40rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Редактировать дефект</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              onSave({
                expectedVersion: item.version,
                location,
                claimDetails,
                notes: notes.trim() ? notes : null,
                defectTypeId: defectTypeId || null,
                workTypeId: workTypeId && workTypeId !== 'none' ? workTypeId : null,
              });
              setOpen(false);
            }}
          >
            <p className="text-sm text-muted-foreground">
              Исправляется только эта позиция. Справочник видов дефектов и остальные дефекты не
              меняются. Статус, срок и начало работы сохраняются.
            </p>
            <div className="grid gap-1.5">
              <Label htmlFor="edit-defect-location">Помещение</Label>
              <Input
                id="edit-defect-location"
                value={location}
                onChange={(event) => setLocation(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="edit-defect-claim">Описание</Label>
              <Textarea
                id="edit-defect-claim"
                value={claimDetails}
                onChange={(event) => setClaimDetails(event.target.value)}
              />
            </div>
            <DirectoryCombobox
              label="Вид дефекта"
              options={(lookups.data?.defectTypes ?? []).map((entry) => ({
                id: entry.id,
                label: entry.name,
              }))}
              value={defectTypeId}
              onChange={setDefectTypeId}
              emptyText="Виды дефектов не загружены"
              addLabel={lookups.data?.canCreate?.defectType ? 'Добавить вид дефекта' : undefined}
              onAdd={
                lookups.data?.canCreate?.defectType
                  ? (query) => setQuickCreate({ kind: 'defect-types', query })
                  : undefined
              }
            />
            <DirectoryCombobox
              label="Вид работ"
              options={(lookups.data?.workTypes ?? []).map((entry) => ({
                id: entry.id,
                label: entry.name,
              }))}
              value={workTypeId || 'none'}
              onChange={setWorkTypeId}
              noneOption={{ id: 'none', label: 'Не указан' }}
            />
            <div className="grid gap-1.5">
              <Label htmlFor="edit-defect-notes">Примечания</Label>
              <Textarea
                id="edit-defect-notes"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
              />
            </div>
            <DialogFooter>
              <Button type="submit">Сохранить</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <DirectoryCreateDialogs
        csrfToken={csrfToken}
        request={quickCreate}
        onClose={() => setQuickCreate(null)}
        onCreated={(kind, created) => {
          if (kind !== 'defect-types') {
            return;
          }
          patchLookups((current) => ({
            ...current,
            defectTypes: current.defectTypes.some((entry) => entry.id === created.id)
              ? current.defectTypes
              : [...current.defectTypes, { id: created.id, name: created.label }],
          }));
          setDefectTypeId(created.id);
        }}
      />
    </>
  );
}

function AddDefectButton({
  act,
  csrfToken,
  onSave,
}: {
  act: ActDetailResponse;
  csrfToken: string;
  onSave: (body: unknown) => void;
}) {
  const lookups = useOperationLookups();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [engineerIds, setEngineerIds] = useState<string[]>([]);
  const [liableIds, setLiableIds] = useState<string[]>([]);
  const [defectTypeId, setDefectTypeId] = useState('');
  const [workTypeId, setWorkTypeId] = useState('');
  const [quickCreate, setQuickCreate] = useState<DirectoryQuickCreateRequest | null>(null);
  const engineerOptions = engineersForObject(lookups.data, act.objectId);
  const firstType = lookups.data?.defectTypes[0]?.id ?? '';

  function patchLookups(updater: (current: OperationLookups) => OperationLookups) {
    queryClient.setQueryData(queryKeys.lookups, (current: OperationLookups | undefined) =>
      current ? updater(current) : current,
    );
  }

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        Добавить дефект
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            setEngineerIds([]);
            setLiableIds([]);
            setDefectTypeId(lookups.data?.defectTypes[0]?.id ?? '');
            setWorkTypeId('');
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Новый дефект</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              onSave({
                expectedActVersion: act.version,
                location: form.get('location'),
                defectTypeId: defectTypeId || firstType,
                workTypeId: workTypeId || undefined,
                claimDetails: form.get('claimDetails'),
                responsibleEngineerIds: engineerIds,
                liableOrganizationIds: liableIds,
              });
              setOpen(false);
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="new-location">Помещение</Label>
              <Input id="new-location" name="location" required />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="new-claim">Описание</Label>
              <Textarea id="new-claim" name="claimDetails" required />
            </div>
            <DirectoryCombobox
              label="Вид дефекта"
              options={(lookups.data?.defectTypes ?? []).map((item) => ({
                id: item.id,
                label: item.name,
              }))}
              value={defectTypeId}
              onChange={setDefectTypeId}
              emptyText="Виды дефектов не загружены"
              addLabel={lookups.data?.canCreate?.defectType ? 'Добавить вид дефекта' : undefined}
              onAdd={
                lookups.data?.canCreate?.defectType
                  ? (query) => setQuickCreate({ kind: 'defect-types', query })
                  : undefined
              }
            />
            <DirectoryCombobox
              label="Вид работ"
              options={(lookups.data?.workTypes ?? []).map((item) => ({
                id: item.id,
                label: item.name,
              }))}
              value={workTypeId || 'none'}
              onChange={setWorkTypeId}
              noneOption={{ id: 'none', label: 'Не указан' }}
              addLabel={lookups.data?.canCreate?.workType ? 'Добавить вид работ' : undefined}
              onAdd={
                lookups.data?.canCreate?.workType
                  ? (query) => setQuickCreate({ kind: 'work-types', query })
                  : undefined
              }
            />
            <DirectoryCombobox
              label="Ответственный инженер"
              placeholder="Не выбран"
              options={engineerOptions}
              value={engineerIds[0] || 'none'}
              onChange={(next) => setEngineerIds(next && next !== 'none' ? [next] : [])}
              noneOption={{ id: 'none', label: 'Не выбран' }}
              emptyText="Нет активных ответственных инженеров"
            />
            <DirectoryCombobox
              label="Виновные организации"
              options={(lookups.data?.liableOrganizations ?? []).map((org) => ({
                id: org.id,
                label: org.officialName,
              }))}
              values={liableIds}
              onValuesChange={setLiableIds}
              addLabel={lookups.data?.canCreate?.organization ? 'Добавить организацию' : undefined}
              onAdd={
                lookups.data?.canCreate?.organization
                  ? (query) =>
                      setQuickCreate({ kind: 'organizations', query, role: 'LIABLE_CONTRACTOR' })
                  : undefined
              }
            />
            <DialogFooter>
              <Button type="submit">Добавить</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <DirectoryCreateDialogs
        csrfToken={csrfToken}
        request={quickCreate}
        onClose={() => setQuickCreate(null)}
        onCreated={(kind, created) => {
          if (kind === 'defect-types') {
            patchLookups((current) => ({
              ...current,
              defectTypes: current.defectTypes.some((item) => item.id === created.id)
                ? current.defectTypes
                : [...current.defectTypes, { id: created.id, name: created.label }],
            }));
            setDefectTypeId(created.id);
          } else if (kind === 'work-types') {
            patchLookups((current) => ({
              ...current,
              workTypes: current.workTypes.some((item) => item.id === created.id)
                ? current.workTypes
                : [...current.workTypes, { id: created.id, name: created.label }],
            }));
            setWorkTypeId(created.id);
          } else if (kind === 'organizations') {
            patchLookups((current) => ({
              ...current,
              liableOrganizations: current.liableOrganizations.some(
                (item) => item.id === created.id,
              )
                ? current.liableOrganizations
                : [...current.liableOrganizations, { id: created.id, officialName: created.label }],
            }));
            setLiableIds((current) =>
              current.includes(created.id) ? current : [...current, created.id],
            );
          }
        }}
      />
    </>
  );
}

function AssignmentEditor({
  act,
  item,
  csrfToken,
  onSave,
}: {
  act: ActDetailResponse;
  item: ActDetailDefectItem;
  csrfToken: string;
  onSave: (body: unknown) => void;
}) {
  const lookups = useOperationLookups();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [engineerIds, setEngineerIds] = useState(
    item.responsibleEngineers.map((entry) => entry.id).filter((id): id is string => Boolean(id)),
  );
  const [liableIds, setLiableIds] = useState(item.liableOrganizations.map((entry) => entry.id));
  const [quickCreate, setQuickCreate] = useState<DirectoryQuickCreateRequest | null>(null);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          setEngineerIds(
            item.responsibleEngineers
              .map((entry) => entry.id)
              .filter((id): id is string => Boolean(id)),
          );
          setLiableIds(item.liableOrganizations.map((entry) => entry.id));
          setOpen(true);
        }}
      >
        Изменить ответственных
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Ответственные</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              onSave({
                expectedVersion: item.version,
                responsibleEngineerIds: engineerIds,
                liableOrganizationIds: liableIds,
                confirmRemoveLastEngineer: engineerIds.length === 0,
              });
              setOpen(false);
            }}
          >
            <DirectoryCombobox
              label="Ответственный инженер"
              placeholder="Не выбран"
              options={engineersForObject(lookups.data, act.objectId)}
              value={engineerIds[0] || 'none'}
              onChange={(next) => setEngineerIds(next && next !== 'none' ? [next] : [])}
              noneOption={{ id: 'none', label: 'Не выбран' }}
              emptyText="Нет активных ответственных инженеров"
            />
            <DirectoryCombobox
              label="Виновные организации"
              options={(lookups.data?.liableOrganizations ?? []).map((org) => ({
                id: org.id,
                label: org.officialName,
              }))}
              values={liableIds}
              onValuesChange={setLiableIds}
              addLabel={lookups.data?.canCreate?.organization ? 'Добавить организацию' : undefined}
              onAdd={
                lookups.data?.canCreate?.organization
                  ? (query) =>
                      setQuickCreate({ kind: 'organizations', query, role: 'LIABLE_CONTRACTOR' })
                  : undefined
              }
            />
            <DialogFooter>
              <Button type="submit">Сохранить</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <DirectoryCreateDialogs
        csrfToken={csrfToken}
        request={quickCreate}
        onClose={() => setQuickCreate(null)}
        onCreated={(kind, created) => {
          if (kind !== 'organizations') {
            return;
          }
          queryClient.setQueryData(queryKeys.lookups, (current: OperationLookups | undefined) =>
            current
              ? {
                  ...current,
                  liableOrganizations: current.liableOrganizations.some(
                    (item) => item.id === created.id,
                  )
                    ? current.liableOrganizations
                    : [
                        ...current.liableOrganizations,
                        { id: created.id, officialName: created.label },
                      ],
                }
              : current,
          );
          setLiableIds((current) =>
            current.includes(created.id) ? current : [...current, created.id],
          );
        }}
      />
    </>
  );
}

function DeadlineEditor({
  item,
  user,
  onSave,
}: {
  item: ActDetailDefectItem;
  user: SafeUserProfile;
  onSave: (body: unknown) => void;
}) {
  const canPlan = hasCapability(user.role, 'EDIT_PLANNED_DEADLINE');
  const canClaim = hasCapability(user.role, 'EDIT_CLAIM_DEADLINE');
  const canThird = hasCapability(user.role, 'EDIT_THIRD_PARTY_DEADLINE');
  const [open, setOpen] = useState(false);
  if (!canPlan && !canClaim && !canThird) {
    return null;
  }
  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        Изменить сроки
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Сроки дефекта</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const reason = String(form.get('reason') ?? '');
              onSave({
                expectedVersion: item.version,
                ...(canPlan ? { plannedDeadline: form.get('plannedDeadline') || null } : {}),
                ...(canClaim ? { claimDeadline: form.get('claimDeadline') || null } : {}),
                ...(canThird ? { thirdPartyDeadline: form.get('thirdPartyDeadline') || null } : {}),
                ...(reason ? { reason } : {}),
              });
              setOpen(false);
            }}
          >
            {canPlan ? (
              <div className="grid gap-1.5">
                <Label>Срок устранения</Label>
                <Input
                  name="plannedDeadline"
                  type="date"
                  defaultValue={item.plannedDeadline ?? ''}
                />
              </div>
            ) : null}
            {canClaim ? (
              <div className="grid gap-1.5">
                <Label>Срок претензии</Label>
                <Input name="claimDeadline" type="date" defaultValue={item.claimDeadline ?? ''} />
              </div>
            ) : null}
            {canThird ? (
              <div className="grid gap-1.5">
                <Label>Срок третьей стороны</Label>
                <Input
                  name="thirdPartyDeadline"
                  type="date"
                  defaultValue={item.thirdPartyDeadline ?? ''}
                />
              </div>
            ) : null}
            <div className="grid gap-1.5">
              <Label>Причина</Label>
              <Input name="reason" />
            </div>
            <DialogFooter>
              <Button type="submit">Сохранить</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function proposalForSlot(item: ActDetailDefectItem, slot: 'A' | 'B' | 'C') {
  if (slot === 'A') {
    return item.proposalA;
  }
  return item.proposalsBC?.find((proposal) => proposal.slot === slot) ?? null;
}

function ProposalEditor({
  item,
  csrfToken,
  canViewBC,
  onSave,
}: {
  item: ActDetailDefectItem;
  csrfToken: string;
  canViewBC: boolean;
  onSave: (slot: 'A' | 'B' | 'C', body: unknown) => void;
}) {
  const lookups = useOperationLookups();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [slot, setSlot] = useState<'A' | 'B' | 'C'>('A');
  const [amount, setAmount] = useState(item.proposalA?.amount ?? '0.00');
  const [organizationId, setOrganizationId] = useState(item.proposalA?.organizationId ?? '');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [quickCreate, setQuickCreate] = useState<DirectoryQuickCreateRequest | null>(null);
  const slots: Array<'A' | 'B' | 'C'> = canViewBC ? ['A', 'B', 'C'] : ['A'];
  const contractors = lookups.data?.alternativeContractors ?? [];
  const currentProposal = proposalForSlot(item, slot);
  const organizationOptions =
    organizationId &&
    !contractors.some((org) => org.id === organizationId) &&
    currentProposal?.contractorName
      ? [{ id: organizationId, officialName: currentProposal.contractorName }, ...contractors]
      : contractors;

  useEffect(() => {
    if (!open || organizationId || !lookups.data?.alternativeContractors?.length) {
      return;
    }
    const fallback =
      proposalForSlot(item, slot)?.organizationId ??
      lookups.data.alternativeContractors[0]?.id ??
      '';
    if (fallback) {
      setOrganizationId(fallback);
    }
  }, [open, organizationId, lookups.data, item, slot]);

  function openEditor() {
    const initial = proposalForSlot(item, 'A');
    setSlot('A');
    setAmount(initial?.amount ?? '0.00');
    setOrganizationId(initial?.organizationId ?? contractors[0]?.id ?? '');
    setValidationError(null);
    setOpen(true);
  }

  function onSlotChange(next: 'A' | 'B' | 'C') {
    setSlot(next);
    const proposal = proposalForSlot(item, next);
    setAmount(proposal?.amount ?? '0.00');
    if (proposal?.organizationId) {
      setOrganizationId(proposal.organizationId);
    }
  }

  return (
    <>
      <Button type="button" variant="outline" onClick={openEditor}>
        Зарегистрировать предложения
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[min(100dvh,40rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Предложение</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!organizationId) {
                setValidationError('Выберите организацию');
                return;
              }
              setValidationError(null);
              onSave(slot, {
                amount,
                alternativeContractorOrganizationId: organizationId,
                expectedVersion: item.proposalA?.version,
              });
              setOpen(false);
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="proposal-slot">Слот</Label>
              <Select
                value={slot}
                onValueChange={(value) => onSlotChange(value as 'A' | 'B' | 'C')}
              >
                <SelectTrigger id="proposal-slot" aria-label="Слот">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent
                  position="popper"
                  className="max-h-[min(16rem,var(--radix-select-content-available-height))]"
                >
                  {slots.map((value) => (
                    <SelectItem key={value} value={value}>
                      {value}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="proposal-amount">Сумма</Label>
              <Input
                id="proposal-amount"
                name="amount"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                required
              />
            </div>
            <DirectoryCombobox
              label="Организация"
              placeholder={lookups.isLoading ? 'Загрузка…' : 'Выберите поставщика работ'}
              emptyText="Нет поставщиков работ"
              options={organizationOptions.map((org) => ({
                id: org.id,
                label: org.officialName,
              }))}
              value={organizationId}
              onChange={(next) => {
                setOrganizationId(next);
                setValidationError(null);
              }}
              loading={lookups.isLoading}
              disabled={lookups.isLoading}
              addLabel={
                lookups.data?.canCreate?.workSupplier ? 'Добавить поставщика работ' : undefined
              }
              onAdd={
                lookups.data?.canCreate?.workSupplier
                  ? (query) =>
                      setQuickCreate({
                        kind: 'organizations',
                        query,
                        role: 'ALTERNATIVE_CONTRACTOR',
                      })
                  : undefined
              }
            />
            {validationError ? <p className="text-sm text-destructive">{validationError}</p> : null}
            <DialogFooter>
              <Button type="submit" disabled={lookups.isLoading}>
                Сохранить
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
          if (kind !== 'organizations') {
            return;
          }
          queryClient.setQueryData(queryKeys.lookups, (current: OperationLookups | undefined) =>
            current
              ? {
                  ...current,
                  alternativeContractors: [
                    ...(current.alternativeContractors ?? []).filter(
                      (item) => item.id !== created.id,
                    ),
                    { id: created.id, officialName: created.label },
                  ],
                }
              : current,
          );
          setOrganizationId(created.id);
          setValidationError(null);
        }}
      />
    </>
  );
}

function ReasonAction({
  label,
  title,
  description,
  fieldLabel,
  confirmLabel,
  onConfirm,
}: {
  label: string;
  title: string;
  description: string;
  fieldLabel: string;
  confirmLabel: string;
  onConfirm: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        {label}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent className="max-w-[calc(100vw-2rem)]">
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={fieldLabel}
            aria-label={fieldLabel}
          />
          <AlertDialogFooter className="flex-col gap-2 sm:flex-row">
            <AlertDialogCancel>Отмена</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!value.trim()) {
                  return;
                }
                onConfirm(value.trim());
              }}
            >
              {confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function ReopenDialog({ onConfirm }: { onConfirm: (reason: string) => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        Вернуть в работу
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Вернуть дефект в работу</AlertDialogTitle>
            <AlertDialogDescription>Укажите причину возврата.</AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Причина возврата в работу"
            aria-label="Причина возврата в работу"
          />
          <AlertDialogFooter>
            <AlertDialogCancel>Отмена</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!reason) {
                  return;
                }
                onConfirm(reason);
              }}
            >
              Вернуть
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export function ActHistory({ actId }: { actId: string }) {
  const history = useQuery({
    queryKey: historyKey(actId),
    refetchOnMount: 'always',
    queryFn: async () => {
      const response = await fetch(`/api/acts/${actId}/history`, { credentials: 'include' });
      if (!response.ok) {
        throw new Error('history');
      }
      return (await response.json()) as {
        items: Array<{
          id: string;
          action: string;
          actorName: string | null;
          actorLastName: string | null;
          actorFirstName: string | null;
          actorMiddleName: string | null;
          occurredAt: string;
          reason: string | null;
          oldValue: unknown;
          newValue: unknown;
        }>;
      };
    },
  });
  if (history.isLoading) {
    return <p className="text-sm text-muted-foreground">Загрузка…</p>;
  }
  if (history.isError) {
    return (
      <ErrorState
        description="Не удалось загрузить историю"
        onRetry={() => void history.refetch()}
      />
    );
  }
  if ((history.data?.items.length ?? 0) === 0) {
    return (
      <EmptyState title="Записей нет" description="История изменений по этому акту пока пуста." />
    );
  }
  return (
    <ol className="timeline grid gap-3 border-l-2 border-brand/30 pl-4">
      {(history.data?.items ?? []).map((item) => (
        <li key={item.id} className="timeline__item grid gap-1">
          <strong>{AUDIT_ACTION_LABELS[item.action] ?? item.action}</strong>
          {item.action === 'ACT_STARTED' ? (
            <>
              <p className="text-sm">
                Кто:{' '}
                {item.actorName && item.actorName !== 'SYSTEM' ? (
                  <PersonName
                    lastName={item.actorLastName}
                    firstName={item.actorFirstName}
                    middleName={item.actorMiddleName}
                    fullName={item.actorName}
                  />
                ) : (
                  'Система'
                )}
              </p>
              <p className="text-sm">
                Дата и время: {new Date(item.occurredAt).toLocaleString('ru-BY')}
              </p>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                {item.actorName && item.actorName !== 'SYSTEM' ? (
                  <PersonName
                    lastName={item.actorLastName}
                    firstName={item.actorFirstName}
                    middleName={item.actorMiddleName}
                    fullName={item.actorName}
                  />
                ) : (
                  'Система'
                )}{' '}
                · {new Date(item.occurredAt).toLocaleString('ru-BY')}
              </p>
              {item.reason ? <p className="text-sm">Причина: {item.reason}</p> : null}
              <p className="text-sm">
                Было: {summarize(item.oldValue)} → Стало: {summarize(item.newValue)}
              </p>
            </>
          )}
        </li>
      ))}
    </ol>
  );
}

function CancelActButton({ onSave }: { onSave: (reason: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        Аннулировать
      </Button>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Аннулировать акт</DialogTitle>
        </DialogHeader>
        <Label htmlFor="cancel-reason">Причина</Label>
        <Textarea
          id="cancel-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
        <DialogFooter>
          <Button
            type="button"
            disabled={pending || reason.trim().length === 0}
            onClick={() => {
              if (pending) {
                return;
              }
              setPending(true);
              void onSave(reason.trim())
                .then((saved) => {
                  if (saved) {
                    setReason('');
                    setOpen(false);
                  }
                })
                .finally(() => setPending(false));
            }}
          >
            Аннулировать
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const HISTORY_FIELD_LABELS: Record<string, string> = {
  plannedDeadline: 'Срок устранения',
  claimDeadline: 'Претензионный срок',
  thirdPartyDeadline: 'Срок третьей стороны',
  location: 'Помещение',
  defectTypeName: 'Вид дефекта',
  workTypeName: 'Вид работ',
  claimDetails: 'Описание',
  notes: 'Примечания',
};

function RequestClosureButton({
  act,
  onSave,
}: {
  act: ActDetailResponse;
  onSave: (reason: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const trimmed = reason.trim();
  const number = displayActNumber({
    officialNumber: act.officialNumber,
    sourceActNumberRaw: act.legacyImport?.sourceActNumberRaw,
  });

  return (
    <>
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        Запросить закрытие без проверки
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setReason('');
          }
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Запросить закрытие без проверки</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!trimmed || pending) {
                return;
              }
              setPending(true);
              void Promise.resolve(onSave(trimmed)).finally(() => {
                setPending(false);
                setOpen(false);
                setReason('');
              });
            }}
          >
            <p className="text-sm">
              Акт {number}. Объект: {displayObjectName(act.objectName)}.
            </p>
            <p className="text-sm">
              Закрытие без проверки не подтверждает устранение дефектов. Акт и дефекты останутся в
              текущих статусах, пока запрос не подтвердят.
            </p>
            <p className="text-sm text-muted-foreground">{act.closureRouteLabel}</p>
            <div className="grid gap-1.5">
              <Label htmlFor="request-closure-reason">Причина</Label>
              <Textarea
                id="request-closure-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                required
              />
            </div>
            <DialogFooter className="flex-col gap-2 sm:flex-row">
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Отмена
              </Button>
              <Button type="submit" disabled={!trimmed || pending}>
                Отправить запрос
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function DecideClosureButtons({
  act,
  onDecide,
}: {
  act: ActDetailResponse;
  onDecide: (body: {
    requestId: string;
    expectedVersion: number;
    defectFingerprint: string;
    decision: 'APPROVE' | 'REJECT';
    reason?: string;
  }) => void;
}) {
  const request = act.closureRequest;
  const [approveOpen, setApproveOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const [snapshot, setSnapshot] = useState({
    version: act.version,
    fingerprint: act.defectFingerprint,
  });
  if (!request) {
    return null;
  }
  const trimmed = reason.trim();
  const number = displayActNumber({
    officialNumber: act.officialNumber,
    sourceActNumberRaw: act.legacyImport?.sourceActNumberRaw,
  });

  function openDecision(kind: 'approve' | 'reject') {
    setSnapshot({ version: act.version, fingerprint: act.defectFingerprint });
    setReason('');
    if (kind === 'approve') {
      setApproveOpen(true);
    } else {
      setRejectOpen(true);
    }
  }

  function submit(decision: 'APPROVE' | 'REJECT') {
    if (pending || (decision === 'REJECT' && !trimmed)) {
      return;
    }
    setPending(true);
    void Promise.resolve(
      onDecide({
        requestId: request!.id,
        expectedVersion: snapshot.version,
        defectFingerprint: snapshot.fingerprint,
        decision,
        ...(decision === 'REJECT' ? { reason: trimmed } : {}),
      }),
    ).finally(() => {
      setPending(false);
      setApproveOpen(false);
      setRejectOpen(false);
      setReason('');
    });
  }

  return (
    <>
      <Button type="button" onClick={() => openDecision('approve')}>
        Подтвердить закрытие без проверки
      </Button>
      <Button type="button" variant="outline" onClick={() => openDecision('reject')}>
        Отклонить запрос
      </Button>
      <Dialog open={approveOpen} onOpenChange={setApproveOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Подтвердить закрытие без проверки</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3 text-sm">
            <p>
              Акт {number}. Объект: {displayObjectName(act.objectName)}.
            </p>
            <p>Причина запроса: {request.reason}</p>
            <p>Закрытие не подтверждает устранение дефектов.</p>
            <div>
              <p className="mb-1 font-medium">Будут закрыты дефекты</p>
              <ul className="grid gap-1">
                {request.unfinishedDefects.map((item) => (
                  <li key={item.id}>
                    {item.location?.trim() || 'Без помещения'} · {item.status}
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <DialogFooter className="flex-col gap-2 sm:flex-row">
            <Button type="button" variant="outline" onClick={() => setApproveOpen(false)}>
              Отмена
            </Button>
            <Button type="button" disabled={pending} onClick={() => submit('APPROVE')}>
              Подтвердить закрытие без проверки
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Отклонить запрос</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              submit('REJECT');
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="reject-closure-reason">Причина отказа</Label>
              <Textarea
                id="reject-closure-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                required
              />
            </div>
            <DialogFooter className="flex-col gap-2 sm:flex-row">
              <Button type="button" variant="outline" onClick={() => setRejectOpen(false)}>
                Отмена
              </Button>
              <Button type="submit" disabled={!trimmed || pending}>
                Отклонить запрос
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function CloseWithoutInspectionButton({
  act,
  onSave,
}: {
  act: ActDetailResponse;
  onSave: (reason: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const unfinished = act.defectItems.filter((item) => item.status !== 'COMPLETED').length;
  const pending = act.defectItems.filter((item) => item.status === 'PENDING_INSPECTION').length;
  const trimmed = reason.trim();

  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="border-amber-400 text-amber-950 hover:bg-amber-50"
        onClick={() => setOpen(true)}
      >
        Закрыть акт без проверки
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setReason('');
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Закрыть акт без проверки?</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!trimmed) {
                return;
              }
              onSave(trimmed);
              setOpen(false);
              setReason('');
            }}
          >
            <p className="text-sm">
              Акт и его незавершённые дефекты будут закрыты без проверки устранения. В истории
              сохранятся ваше имя, дата и причина. Это действие не подтверждает фактическое
              устранение дефектов.
            </p>
            <p className="text-sm text-muted-foreground">
              Акт{' '}
              {displayActNumber({
                officialNumber: act.officialNumber,
                sourceActNumberRaw: act.legacyImport?.sourceActNumberRaw,
              })}
              {' · '}
              {displayObjectName(act.objectName)}
            </p>
            <p className="text-sm">Незавершённых дефектов: {unfinished}</p>
            {pending > 0 ? <p className="text-sm">Ожидают проверки: {pending}</p> : null}
            <div className="grid gap-1.5">
              <Label htmlFor="close-without-inspection-reason">Причина закрытия без проверки</Label>
              <Textarea
                id="close-without-inspection-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                required
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Отмена
              </Button>
              <Button type="submit" variant="outline" disabled={!trimmed}>
                Закрыть акт без проверки
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function successMessage(path: string, actStatus?: string) {
  if (path.endsWith('/header')) {
    return 'Данные акта сохранены';
  }
  if (path.endsWith('/accept-repair')) {
    return actStatus === 'COMPLETED'
      ? 'Устранение принято. Акт завершён.'
      : 'Устранение принято. Акт будет завершён после завершения всех его дефектов.';
  }
  if (path.endsWith('/complete')) {
    return actStatus === 'COMPLETED'
      ? 'Дефект завершён. Акт завершён.'
      : 'Дефект завершён. Акт будет завершён после завершения всех его дефектов.';
  }
  if (path.endsWith('/submit-for-inspection')) {
    return 'Дефект передан на проверку';
  }
  if (path.endsWith('/close-without-inspection/requests')) {
    return 'Запрос на закрытие без проверки отправлен';
  }
  if (path.endsWith('/close-without-inspection/decisions')) {
    return 'Решение по запросу сохранено';
  }
  if (path.endsWith('/close-without-inspection')) {
    return 'Акт закрыт без проверки';
  }
  if (/\/defects\/[^/]+$/.test(path)) {
    return 'Дефект сохранён';
  }
  return 'Изменения сохранены';
}

function summarize(value: unknown): string {
  if (!value || typeof value !== 'object') {
    return '—';
  }
  return Object.entries(value as Record<string, unknown>)
    .map(([key, nested]) => `${HISTORY_FIELD_LABELS[key] ?? key}: ${String(nested)}`)
    .join(', ');
}
