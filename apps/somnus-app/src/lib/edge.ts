import type {
  AnswerSubmitRequest,
  AssessmentClaimResponse,
  AssessmentClaimTokenResponse,
  AssessmentContentResponse,
  AssessmentCreateRequest,
  AssessmentCreateResponse,
  AssessmentResult,
  AssessmentSnapshotResponse,
  ConsentPurposeKey,
  ConsentReceipt,
  ConsentRecordsResponse,
  ConsentStatusListResponse,
  CurrentLegalDocumentsResponse,
  FunnelAnswerRequest,
  FunnelConfigResponse,
  FunnelDictationRequest,
  FunnelDictationSession,
  FunnelOwnSessions,
  FunnelState,
  Invitation,
  InvitationAcceptRequest,
  InvitationCreateRequest,
  InvitationCreateResponse,
  InvitationPreviewRequest,
  InvitationPreviewResponse,
  KidsAnswerRequest,
  KidsCreateRequest,
  KidsDiaryEntry,
  KidsDiaryState,
  KidsState,
  Membership,
  MeResponse,
  Organization,
  OrganizationCreateRequest,
  OwnAssessmentsResponse,
  PersonReportResponse,
  PlatformInvitation,
  PlatformInvitationAcceptRequest,
  ProfilePatchRequest,
  RegistrationRequest,
  SessionResponse,
  SignInLinkRequest,
  SupportedLocale,
} from "@somnus/api-contracts";
import { api, BinaryBody } from "./api.js";

/**
 * Typed edge-api surface (the only backend the SPA talks to, build plan
 * §5.2). Request/response types come from `@somnus/api-contracts`, so
 * the contract is the single source of truth on both sides.
 */
export const edge = {
  platformInvitation: (invitationId: string): Promise<PlatformInvitation> =>
    api.post<PlatformInvitation>("/v1/platform-invitation/lookup", { invitationId }),
  acceptPlatformInvitation: (body: PlatformInvitationAcceptRequest): Promise<void> =>
    api.post<void>("/v1/platform-invitation/accept", body),
  createSession: (idToken: string): Promise<SessionResponse> =>
    api.post<SessionResponse>("/v1/sessions", { idToken }),
  getMe: (): Promise<MeResponse> => api.get<MeResponse>("/v1/me"),
  /** Pre-login: The Somnus emails the sign-in link from its own domain. */
  requestSignInLink: (body: SignInLinkRequest): Promise<void> =>
    api.post<void>("/v1/auth/email-link", body),
  register: (body: RegistrationRequest): Promise<MeResponse> =>
    api.post<MeResponse>("/v1/registration", body),
  patchProfile: (body: ProfilePatchRequest): Promise<void> =>
    api.patch<void>("/v1/me/profile", body),
  /** A re-encoded image (see lib/photo.ts): image/webp or image/jpeg, at most 1 MB. */
  uploadPhoto: (image: Blob): Promise<void> =>
    api.put<void>("/v1/me/photo", new BinaryBody(image, image.type)),
  removePhoto: (): Promise<void> => api.del<void>("/v1/me/photo"),
  /** The photo URL; `version` (the photo's change time) keeps a new photo from showing stale. */
  photoUrl: (version: string): string => api.url(`/v1/me/photo?v=${encodeURIComponent(version)}`),
  /** The person's AI-written report for an assessment (written once, then stored). */
  getPersonReport: (sessionId: string, locale: SupportedLocale): Promise<PersonReportResponse> =>
    api.get<PersonReportResponse>(
      `/v1/assessments/${encodeURIComponent(sessionId)}/report?locale=${encodeURIComponent(locale)}`,
    ),
  /** The PDF report for one of the person's saved assessments (a download link). */
  assessmentReportUrl: (sessionId: string, locale: SupportedLocale): string =>
    api.url(
      `/v1/reports/assessments/${encodeURIComponent(sessionId)}/pdf?locale=${encodeURIComponent(locale)}`,
    ),
  logout: (): Promise<void> => api.del<void>("/v1/sessions/current"),
  createOrganization: (body: OrganizationCreateRequest): Promise<Organization> =>
    api.post<Organization>("/v1/organizations", body),
  listMembers: (organizationId: string): Promise<Membership[]> =>
    api.get<Membership[]>(`/v1/organizations/${organizationId}/members`),
  invite: (
    organizationId: string,
    body: InvitationCreateRequest,
  ): Promise<InvitationCreateResponse> =>
    api.post<InvitationCreateResponse>(`/v1/organizations/${organizationId}/invitations`, body),
  acceptInvitation: (body: InvitationAcceptRequest): Promise<Invitation> =>
    api.post<Invitation>("/v1/invitations/accept", body),
  /** Pre-login: the only invitation call that works without a session (Addendum A 14.2). */
  previewInvitation: (body: InvitationPreviewRequest): Promise<InvitationPreviewResponse> =>
    api.post<InvitationPreviewResponse>("/v1/invitations/preview", body),

  // --- Consent (build plan §13) ---
  /**
   * The current legal documents in `locale`. A receipt binds to the text in
   * the language it is signed in, so what is shown is what is signed.
   */
  getLegalDocuments: (locale: SupportedLocale): Promise<CurrentLegalDocumentsResponse> =>
    api.get<CurrentLegalDocumentsResponse>(
      `/v1/legal-documents/current?locale=${encodeURIComponent(locale)}`,
    ),
  getConsentStatus: (): Promise<ConsentStatusListResponse> =>
    api.get<ConsentStatusListResponse>("/v1/consents/current"),
  getConsentRecords: (): Promise<ConsentRecordsResponse> =>
    api.get<ConsentRecordsResponse>("/v1/consents/receipts"),
  recordConsent: (
    purposeKey: ConsentPurposeKey,
    source: string,
    locale: SupportedLocale,
  ): Promise<ConsentReceipt> =>
    api.post<ConsentReceipt>("/v1/consents", { purposeKey, source, locale }),
  withdrawConsent: (receiptId: string): Promise<void> =>
    api.post<void>(`/v1/consents/${encodeURIComponent(receiptId)}/withdraw`, {}),

  // --- Morpheo anonymous assessment (build plan §20 Checkpoint 10.3) ---
  getAssessmentContent: (): Promise<AssessmentContentResponse> =>
    api.get<AssessmentContentResponse>("/v1/assessments/content"),
  createAssessment: (body: AssessmentCreateRequest): Promise<AssessmentCreateResponse> =>
    api.post<AssessmentCreateResponse>("/v1/assessments", body),
  submitAssessmentAnswer: (
    sessionId: string,
    body: AnswerSubmitRequest,
  ): Promise<AssessmentResult> =>
    api.post<AssessmentResult>(`/v1/assessments/${sessionId}/answers`, body),
  getAssessmentSummary: (sessionId: string): Promise<AssessmentResult> =>
    api.get<AssessmentResult>(`/v1/assessments/${sessionId}/summary`),
  requestAssessmentClaimToken: (sessionId: string): Promise<AssessmentClaimTokenResponse> =>
    api.post<AssessmentClaimTokenResponse>(`/v1/assessments/${sessionId}/claim-token`),
  claimAssessment: (token: string): Promise<AssessmentClaimResponse> =>
    api.post<AssessmentClaimResponse>("/v1/assessments/claim", { token }),
  getAssessmentSnapshot: (sessionId: string): Promise<AssessmentSnapshotResponse> =>
    api.get<AssessmentSnapshotResponse>(
      `/v1/assessments/${encodeURIComponent(sessionId)}/snapshot`,
    ),
  /** The signed-in person's own saved assessments, newest first. */
  getOwnAssessments: (): Promise<OwnAssessmentsResponse> =>
    api.get<OwnAssessmentsResponse>("/v1/assessments/mine"),

  // --- Morpheo v2: the embudo v0.2 interview. The engine serves each step. ---
  /** Which flow the app runs (v1 or v2): one config change in morpheo rolls back. */
  getFunnelConfig: (): Promise<FunnelConfigResponse> =>
    api.get<FunnelConfigResponse>("/v1/funnel/config"),
  /**
   * Starts an interview in the app's language: morpheo holds it in that language
   * from start to report (Spanish where it does not have it).
   */
  startFunnel: (panel: boolean, locale: SupportedLocale): Promise<FunnelState> =>
    api.post<FunnelState>(`/v1/funnel/sessions${panelQuery(panel)}`, {
      consentGiven: true,
      locale,
    }),
  /** The signed-in person's own finished interviews (their list in Mi espacio). */
  getOwnFunnelSessions: (): Promise<FunnelOwnSessions> =>
    api.get<FunnelOwnSessions>("/v1/funnel/sessions"),
  getFunnel: (sessionId: string, panel: boolean): Promise<FunnelState> =>
    api.get<FunnelState>(
      `/v1/funnel/sessions/${encodeURIComponent(sessionId)}${panelQuery(panel)}`,
    ),
  answerFunnel: (
    sessionId: string,
    body: FunnelAnswerRequest,
    panel: boolean,
  ): Promise<FunnelState> =>
    api.post<FunnelState>(
      `/v1/funnel/sessions/${encodeURIComponent(sessionId)}/answers${panelQuery(panel)}`,
      body,
    ),
  backFunnel: (sessionId: string, panel: boolean): Promise<FunnelState> =>
    api.post<FunnelState>(
      `/v1/funnel/sessions/${encodeURIComponent(sessionId)}/back${panelQuery(panel)}`,
    ),
  rewindFunnel: (sessionId: string, key: string, panel: boolean): Promise<FunnelState> =>
    api.post<FunnelState>(
      `/v1/funnel/sessions/${encodeURIComponent(sessionId)}/rewind${panelQuery(panel)}`,
      { key },
    ),
  /** A one-minute pass to dictate the free-text step. The audio does not come here. */
  dictateFunnel: (
    sessionId: string,
    lang: FunnelDictationRequest["lang"],
  ): Promise<FunnelDictationSession> =>
    api.post<FunnelDictationSession>(
      `/v1/funnel/sessions/${encodeURIComponent(sessionId)}/dictation`,
      { lang },
    ),
  /** The person's own v2 report as a PDF (a download link; signed-in owners only). */
  funnelReportUrl: (sessionId: string, locale: SupportedLocale): string =>
    api.url(
      `/v1/funnel/sessions/${encodeURIComponent(sessionId)}/report.pdf?locale=${encodeURIComponent(locale)}`,
    ),

  startKids: (body: KidsCreateRequest): Promise<KidsState> =>
    api.post<KidsState>("/v1/kids/sessions", body),
  getKids: (sessionId: string, locale: SupportedLocale): Promise<KidsState> =>
    api.get<KidsState>(
      `/v1/kids/sessions/${encodeURIComponent(sessionId)}?locale=${encodeURIComponent(locale)}`,
    ),
  answerKids: (
    sessionId: string,
    body: KidsAnswerRequest,
    locale: SupportedLocale,
  ): Promise<KidsState> =>
    api.post<KidsState>(
      `/v1/kids/sessions/${encodeURIComponent(sessionId)}/answers?locale=${encodeURIComponent(locale)}`,
      body,
    ),
  backKids: (sessionId: string, locale: SupportedLocale): Promise<KidsState> =>
    api.post<KidsState>(
      `/v1/kids/sessions/${encodeURIComponent(sessionId)}/back?locale=${encodeURIComponent(locale)}`,
    ),
  rewindKids: (
    sessionId: string,
    key: string,
    revision: number,
    locale: SupportedLocale,
  ): Promise<KidsState> =>
    api.post<KidsState>(
      `/v1/kids/sessions/${encodeURIComponent(sessionId)}/rewind?locale=${encodeURIComponent(locale)}`,
      { key, revision },
    ),
  getKidsDiary: (sessionId: string): Promise<KidsDiaryState> =>
    api.get<KidsDiaryState>(`/v1/kids/sessions/${encodeURIComponent(sessionId)}/diary`),
  recordKidsDiary: (sessionId: string, entry: KidsDiaryEntry): Promise<KidsDiaryState> =>
    api.post<KidsDiaryState>(`/v1/kids/sessions/${encodeURIComponent(sessionId)}/diary`, entry),
};

/** The team panel is asked for only by staff; the edge keeps it only for them. */
function panelQuery(panel: boolean): string {
  return panel ? "?panel=1" : "";
}
