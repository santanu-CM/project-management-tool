import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  closestCorners,
  pointerWithin,
  rectIntersection,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
} from "@dnd-kit/sortable";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AddListColumn } from "./AddListColumn";
import type { BoardData, BoardTask, OrgMember } from "./api";
import { BoardColumn } from "./BoardColumn";
import { TaskCardFace } from "./TaskCard";
import { resolveAvatarPeople } from "./UserAvatar";
import {
  columnSortId,
  columnsFromBoard,
  computedMoveFromColumns,
  mergeBoardIdsIntoColumns,
  moveItemInColumns,
  parseColumnSortId,
  parseListDropId,
  type ColumnOrder,
  type ComputedMove,
} from "./order";

const collisionDetection: CollisionDetection = (args) => {
  const activeType = args.active.data.current?.type;
  if (activeType === "column") {
    return closestCenter(args);
  }
  const pointerHits = pointerWithin(args);
  const hits = pointerHits.length > 0 ? pointerHits : rectIntersection(args);
  // Prefer task cards, then list droppables - never prefer column sortables (`col:`)
  // for task drags, or empty newly-created columns become undroppable.
  const cardHits = hits.filter((hit) => {
    const id = String(hit.id);
    return !parseListDropId(id) && !parseColumnSortId(id);
  });
  if (cardHits.length > 0) {
    return cardHits;
  }
  const listHits = hits.filter((hit) => Boolean(parseListDropId(String(hit.id))));
  if (listHits.length > 0) {
    return listHits;
  }
  const columnHits = hits.filter((hit) => Boolean(parseColumnSortId(String(hit.id))));
  if (columnHits.length > 0) {
    return columnHits;
  }
  if (hits.length > 0) {
    return hits;
  }
  return closestCorners(args);
};

function findTask(board: BoardData, taskId: string): BoardTask | undefined {
  for (const list of board.lists) {
    const task = list.tasks.find((row) => row.id === taskId);
    if (task) {
      return task;
    }
  }
  return undefined;
}

function isColumnDrag(event: { active: { data: { current?: { type?: string } } } }) {
  return event.active.data.current?.type === "column";
}

export function BoardView({
  board,
  members,
  timeZone,
  canWrite,
  canCreate,
  canManageLists,
  cardDragEnabled,
  userId,
  role,
  createPending,
  createError,
  createListPending,
  createListError,
  renameListPending,
  renameListError,
  renameListTargetId,
  deleteListPending,
  deleteListError,
  deleteListTargetId,
  loadMorePendingStageId,
  onCreate,
  onCreateList,
  onRenameList,
  onDeleteList,
  onClearDeleteListError,
  onReorderLists,
  onMove,
  onLoadMore,
  onOpenTask,
  onDeleteTask,
}: {
  board: BoardData;
  members: OrgMember[];
  timeZone: string;
  canWrite: boolean;
  canCreate: boolean;
  canManageLists: boolean;
  /** False on "All lists" - card DnD disabled. */
  cardDragEnabled: boolean;
  userId: string | undefined;
  role: string | undefined;
  createPending: boolean;
  createError?: string;
  createListPending: boolean;
  createListError?: string;
  renameListPending: boolean;
  renameListError?: string;
  renameListTargetId?: string | null;
  deleteListPending: boolean;
  deleteListError?: string;
  deleteListTargetId?: string | null;
  loadMorePendingStageId?: string | null;
  onCreate: (stageId: string, title: string) => Promise<void> | void;
  onCreateList: (name: string, isDoneColumn: boolean) => Promise<void> | void;
  onRenameList: (
    stageId: string,
    input: { name: string; isDoneColumn: boolean },
  ) => Promise<void> | void;
  onDeleteList: (stageId: string) => Promise<void> | void;
  onClearDeleteListError: () => void;
  onReorderLists: (orderedIds: string[]) => void;
  onMove: (move: ComputedMove) => void;
  onLoadMore: (stageId: string) => void;
  onOpenTask: (taskId: string) => void;
  onDeleteTask: (task: BoardTask) => void;
}) {
  const { t } = useTranslation("board");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeDragType, setActiveDragType] = useState<"task" | "column" | null>(null);
  const [draft, setDraft] = useState<ColumnOrder | null>(null);
  const [columnOrder, setColumnOrder] = useState<string[] | null>(null);
  const originRef = useRef<ColumnOrder | null>(null);
  const draftRef = useRef<ColumnOrder | null>(null);
  const columnOriginRef = useRef<string[] | null>(null);
  const columnOrderRef = useRef<string[] | null>(null);

  const skipClickRef = useRef(false);
  const writeDraft = (next: ColumnOrder | null) => {
    draftRef.current = next;
    setDraft(next);
  };
  const writeColumnOrder = (next: string[] | null) => {
    columnOrderRef.current = next;
    setColumnOrder(next);
  };

  // If stages are added/removed while a stale columnOrder is held, clear it so
  // newly created columns mount as droppables without a full page reload.
  const boardListKey = board.lists.map((list) => list.id).join(",");
  useEffect(() => {
    const held = columnOrderRef.current;
    if (!held) {
      return;
    }
    const boardIds = board.lists.map((list) => list.id);
    const sameMembership =
      held.length === boardIds.length && held.every((id) => boardIds.includes(id));
    if (!sameMembership) {
      writeColumnOrder(null);
    }
    // writeColumnOrder is stable enough for this sync; boardListKey drives the effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardListKey]);

  // Load-more (or any prefix growth) while a card drag is active: fold new ids
  // into draft + origin so the window stays coherent and the in-flight drop
  // still resolves against the loaded prefix.
  const boardTaskKey = board.lists.map((list) => `${list.id}:${list.tasks.map((t) => t.id).join(",")}`).join("|");
  useEffect(() => {
    const draftNow = draftRef.current;
    if (!draftNow) {
      return;
    }
    const mergedDraft = mergeBoardIdsIntoColumns(draftNow, board);
    if (mergedDraft !== draftNow) {
      writeDraft(mergedDraft);
    }
    const originNow = originRef.current;
    if (originNow) {
      const mergedOrigin = mergeBoardIdsIntoColumns(originNow, board);
      if (mergedOrigin !== originNow) {
        originRef.current = mergedOrigin;
      }
    }
    // boardTaskKey is the intentional dependency (prefix growth).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardTaskKey]);

  const membersById = useMemo(
    () => new Map(members.map((member) => [member.userId, member])),
    [members],
  );
  const taskById = useMemo(() => {
    const map = new Map<string, BoardTask>();
    for (const list of board.lists) {
      for (const task of list.tasks) {
        map.set(task.id, task);
      }
    }
    return map;
  }, [board]);
  const titlesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const task of taskById.values()) {
      map.set(task.id, task.title);
    }
    return map;
  }, [taskById]);
  const listById = useMemo(() => new Map(board.lists.map((list) => [list.id, list])), [board]);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const openTask = (id: string) => {
    if (skipClickRef.current) {
      return;
    }
    onOpenTask(id);
  };
  const activeTask =
    activeDragType === "task" && activeId
      ? taskById.get(activeId) ?? findTask(board, activeId)
      : undefined;

  const orderedListIds = columnOrder ?? board.lists.map((list) => list.id);
  const lists = orderedListIds
    .map((listId) => {
      const list = listById.get(listId);
      if (!list) {
        return null;
      }
      return {
        ...list,
        tasks: (draft?.[list.id] ?? list.tasks.map((task) => task.id))
          .map((id) => taskById.get(id))
          .filter((task): task is BoardTask => Boolean(task)),
      };
    })
    .filter((list): list is NonNullable<typeof list> => Boolean(list));

  const columnSortIds = orderedListIds.map((id) => columnSortId(id));
  const listCount = board.lists.length;
  const canDragCards = cardDragEnabled && (canWrite || canCreate);

  const columns = lists.map((list) => (
    <BoardColumn
      key={list.id}
      list={list}
      membersById={membersById}
      titlesById={titlesById}
      timeZone={timeZone}
      canCreate={canCreate}
      canDrag={canDragCards}
      canManageLists={canManageLists}
      listCount={listCount}
      userId={userId}
      role={role}
      createPending={createPending}
      createError={createError}
      renamePending={renameListPending && renameListTargetId === list.id}
      renameError={renameListTargetId === list.id ? renameListError : undefined}
      deletePending={deleteListPending && deleteListTargetId === list.id}
      deleteError={deleteListTargetId === list.id ? deleteListError : undefined}
      loadMorePending={loadMorePendingStageId === list.id}
      onCreate={(title) => onCreate(list.id, title)}
      onRename={(input) => onRenameList(list.id, input)}
      onDeleteList={() => onDeleteList(list.id)}
      onClearDeleteError={onClearDeleteListError}
      onLoadMore={() => onLoadMore(list.id)}
      onOpenTask={openTask}
      onDeleteTask={onDeleteTask}
    />
  ));

  const boardRow = (
    <div className="flex h-full min-h-0 gap-4 overflow-x-auto overflow-y-hidden px-6 py-6">
      {canManageLists ? (
        <SortableContext items={columnSortIds} strategy={horizontalListSortingStrategy}>
          {columns}
        </SortableContext>
      ) : (
        columns
      )}
      {canManageLists ? (
        <AddListColumn
          onSubmit={onCreateList}
          pending={createListPending}
          error={createListError}
        />
      ) : null}
    </div>
  );

  const needsDnd = canDragCards || canManageLists;

  if (board.lists.length === 0 && !canManageLists) {
    return (
      <div className="px-8 py-10">
        <h2 className="text-heading font-semibold text-neutral-900">{t("noListsTitle")}</h2>
        <p className="mt-2 text-body text-neutral-700">{t("noListsBody")}</p>
      </div>
    );
  }

  if (board.lists.length === 0 && canManageLists) {
    return (
      <div className="flex h-full min-h-0 gap-4 overflow-x-auto overflow-y-hidden px-6 py-6">
        <AddListColumn
          onSubmit={onCreateList}
          pending={createListPending}
          error={createListError}
        />
      </div>
    );
  }

  if (!needsDnd) {
    return boardRow;
  }

  const resetDragState = () => {
    originRef.current = null;
    writeDraft(null);
    columnOriginRef.current = null;
    writeColumnOrder(null);
    setActiveId(null);
    setActiveDragType(null);
  };

  const handleDragStart = (event: DragStartEvent) => {
    skipClickRef.current = true;
    if (isColumnDrag(event)) {
      const order = orderedListIds;
      columnOriginRef.current = order;
      writeColumnOrder(order);
      setActiveDragType("column");
      setActiveId(String(event.active.id));
      return;
    }
    if (!canDragCards) {
      skipClickRef.current = false;
      return;
    }
    const origin = columnsFromBoard(board);
    originRef.current = origin;
    writeDraft(origin);
    setActiveDragType("task");
    setActiveId(String(event.active.id));
  };

  const handleDragOver = (event: DragOverEvent) => {
    if (isColumnDrag(event)) {
      const activeListId = parseColumnSortId(String(event.active.id));
      const overListId = event.over ? parseColumnSortId(String(event.over.id)) : null;
      if (!activeListId || !overListId || activeListId === overListId) {
        return;
      }
      const order = columnOrderRef.current ?? board.lists.map((list) => list.id);
      const from = order.indexOf(activeListId);
      const to = order.indexOf(overListId);
      if (from < 0 || to < 0 || from === to) {
        return;
      }
      writeColumnOrder(arrayMove(order, from, to));
      return;
    }
    const overId = event.over?.id;
    if (!overId) {
      return;
    }
    const current = draftRef.current ?? columnsFromBoard(board);
    const next = moveItemInColumns(current, String(event.active.id), String(overId));
    if (next) {
      writeDraft(next);
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    if (isColumnDrag(event)) {
      const origin = columnOriginRef.current ?? board.lists.map((list) => list.id);
      const next = columnOrderRef.current ?? origin;
      const changed =
        next.length === origin.length && next.some((id, index) => id !== origin[index]);
      if (changed) {
        onReorderLists(next);
      }
      writeColumnOrder(null);
      columnOriginRef.current = null;
      setActiveId(null);
      setActiveDragType(null);
      window.setTimeout(() => {
        skipClickRef.current = false;
      }, 0);
      return;
    }

    const origin = originRef.current ?? columnsFromBoard(board);
    let next = draftRef.current ?? origin;
    const overId = event.over ? String(event.over.id) : null;
    // Final snap: resolve over a card, list droppable, or column sortable.
    if (overId) {
      next = moveItemInColumns(next, String(event.active.id), overId) ?? next;
    }
    const move = computedMoveFromColumns(origin, next, String(event.active.id), {
      overId,
      hasMoreByStage: Object.fromEntries(board.lists.map((list) => [list.id, list.hasMore])),
    });
    if (move) {
      onMove(move);
    }
    originRef.current = null;
    writeDraft(null);
    setActiveId(null);
    setActiveDragType(null);
    window.setTimeout(() => {
      skipClickRef.current = false;
    }, 0);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragCancel={() => {
        resetDragState();
        skipClickRef.current = false;
      }}
      onDragEnd={handleDragEnd}
    >
      {boardRow}
      <DragOverlay dropAnimation={null}>
        {activeTask ? (
          <TaskCardFace
            task={activeTask}
            assignees={resolveAvatarPeople(activeTask.assigneeUserIds, membersById)}
            timeZone={timeZone}
            parentTitle={
              activeTask.parentTaskId ? titlesById.get(activeTask.parentTaskId) : undefined
            }
            overlay
          />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
