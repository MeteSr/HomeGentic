/**
 * The web app's side of the assistant's record tools (ease-of-use steps 4
 * and 5): the shared tools in @homegentic/shared/assistantRecordTools, run
 * with this app's canister calls. The mobile app supplies its own.
 */
import {
  runRecordTool as runShared,
  type RecordToolPorts,
  type RecordToolResult,
} from "@homegentic/shared/assistantRecordTools";
import { billService } from "./billService";
import { insurancePolicyService } from "./insurancePolicy";
import { roomService } from "./room";
import { maintenanceService } from "./maintenance";
import { moveInPlanService } from "./moveInPlan";
import { recurringService } from "./recurringService";
import { houseGuideService } from "./houseGuide";
import { fsboService } from "./fsbo";
import { listingService } from "./listing";

export { RECORD_TOOL_LABELS, type RecordToolName } from "@homegentic/shared/assistantRecordTools";

const webPorts: RecordToolPorts = {
  addBill: (args) => billService.addBill(args),
  getPolicy: (propertyId) => insurancePolicyService.get(propertyId),
  savePolicy: (propertyId, policy) => insurancePolicyService.save(propertyId, policy),
  getRooms: (propertyId) => roomService.getRoomsByProperty(propertyId),
  createRoom: (propertyId, name) =>
    roomService.createRoom({
      propertyId,
      name,
      floorName: "",
      floorType: "",
      paintColor: "",
      paintBrand: "",
      paintCode: "",
      notes: "",
    }),
  addFixture: (roomId, fixture) => roomService.addFixture(roomId, fixture),
  getSchedule: (propertyId) => maintenanceService.getScheduleByProperty(propertyId),
  markTaskDone: async (taskId) => (await maintenanceService.markCompleted(taskId)) !== null,
  getMoveInTasks: async (propertyId) => (await moveInPlanService.get(propertyId))?.tasks ?? null,
  tickMoveInTask: async (propertyId, taskId) => {
    await moveInPlanService.setStep(propertyId, taskId, true);
  },
  getService: async (serviceId) => {
    const s = await recurringService.getById(serviceId);
    return s && { id: s.id, propertyId: String(s.propertyId), providerName: s.providerName };
  },
  logVisit: async (serviceId, date, note) => {
    await recurringService.addVisitLog(serviceId, date, note);
  },
  getHouseGuide: (propertyId) => houseGuideService.get(propertyId),
  getListing: (propertyId) => fsboService.getRecord(propertyId),
  getBidRequests: async () =>
    (await listingService.getMyBidRequests()).map((r) => ({ ...r, propertyId: String(r.propertyId) })),
  getBidProgress: (requestId) => listingService.getBidProgress(requestId),
};

/** Runs one of the record tools, or returns null when `name` isn't one of them. */
export function runRecordTool(name: string, input: Record<string, unknown>): Promise<RecordToolResult> | null {
  return runShared(name, input, webPorts);
}
