export const ownerGiftMaxPoints = 500
export type ManualPointsStatus = 'requested' | 'approved' | 'rejected' | 'gifted'
export interface ManualPointsRequest {memberNo:string;pointsDelta:number;reason:string}
export interface ManualPointsDecision {requestId:string;decision:'approve'|'reject';reason:string}
export interface ManualPointsResult {requestId:string;status:ManualPointsStatus;pointsDelta:number;availableDelta:number;balance:number|null;pendingRecoveryPoints:number|null}
export interface ManualPointsRow {id:string;memberNo:string;pointsDelta:number;reason:string;requestedBy:string;requesterName:string;createdAt:string;status:ManualPointsStatus;decisionReason:string|null;deciderName:string|null;expiresAt:string|null;availableDelta:number|null}
export interface ManualPointsBoard {ownerGiftEnabled?:boolean;scopeKey:string;employeeId:string;items:ManualPointsRow[];page:number;hasMore:boolean}
