export type Equipment = 'camera' | 'lighting';
export type Reservation = Equipment | null;

export interface MessageState {
  reservation: Reservation;
}

export interface MessageResult extends MessageState {
  reply: string;
}

export type MessageHandler = (state: Readonly<MessageState>, message: string) => MessageResult;

export interface ScenarioStep {
  message: string;
  expected: MessageResult;
}

export interface Scenario {
  id: string;
  title: string;
  steps: readonly ScenarioStep[];
}

export interface Observation {
  id: string;
  input: string;
  actual: MessageResult;
  expected: MessageResult;
  pass: boolean;
  mismatches: Array<'reply' | 'reservation'>;
}

export interface ScenarioResult {
  id: string;
  title: string;
  steps: Observation[];
  pass: boolean;
}

export interface RegressionReport {
  mode: 'synthetic_fixture';
  passed: boolean;
  checks: ScenarioResult[];
  passedChecks: number;
  totalChecks: number;
}

export interface ActionDescriptor {
  id: string;
  label: string;
  inputSchema: Record<string, unknown>;
  mutates: boolean;
}

export interface MessageSurfaceState extends Record<string, unknown> {
  mode: 'synthetic_fixture';
  actualReservation: Reservation;
  expectedReservation: Reservation;
  turns: Observation[];
  report: RegressionReport | null;
}

export interface MessageSurface {
  id: string;
  projectId: string;
  kind: 'simulator';
  title: string;
  revision: number;
  state: MessageSurfaceState;
  actions: ActionDescriptor[];
}

export interface ActionResult {
  surface: MessageSurface;
  observation?: Observation;
  regression?: RegressionReport;
}
