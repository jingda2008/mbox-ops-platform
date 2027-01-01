export const ownerDirectPointsLimit = 500
export type OwnerPointsAction = 'gift' | 'deduct'
export function validOwnerPoints(action:OwnerPointsAction, delta:number) {
 return Number.isSafeInteger(delta) && Math.abs(delta)<=ownerDirectPointsLimit &&
  ((action==='gift'&&delta>0)||(action==='deduct'&&delta<0))
}
export type ManualPointsStatus = 'requested' | 'approved' | 'rejected' | 'gifted' | 'deducted'
export interface ManualPointsRequest {memberNo:string;pointsDelta:number;reason:string}
export interface ManualPointsDecision {requestId:string;decision:'approve'|'reject';reason:string}
export interface ManualPointsResult {requestId:string;status:ManualPointsStatus;pointsDelta:number;availableDelta:number;balance:number|null;pendingRecoveryPoints:number|null}
export interface ManualPointsRow {ledgerEntryId?:string|null;recentDirectPoints?:number|null;ownerReview?:boolean;id:string;memberNo:string;pointsDelta:number;reason:string;requestedBy:string;requesterName:string;createdAt:string;status:ManualPointsStatus;decisionReason:string|null;deciderName:string|null;expiresAt:string|null;availableDelta:number|null}
export interface ManualPointsBoard {ownerGiftEnabled?:boolean;ownerDeductionEnabled?:boolean;scopeKey:string;employeeId:string;items:ManualPointsRow[];page:number;hasMore:boolean}
export interface ManualPointsMemberPreview {memberNo:string;phoneTail:string|null;availablePoints:number;deductiblePoints:number}
