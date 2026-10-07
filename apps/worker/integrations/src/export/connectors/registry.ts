/* eslint-disable @typescript-eslint/no-explicit-any -- connectors are heterogeneous in their config type */
import { fail } from "../../errors";
import { dhis2Connector } from "./dhis2";
import { flatFileConnector } from "./flatfile";
import type { ExportConnector } from "./types";

const connectors = new Map<string, ExportConnector<any>>();

export function registerConnector(c: ExportConnector<any>): void {
  connectors.set(c.kind, c);
}

registerConnector(dhis2Connector);
registerConnector(flatFileConnector);

export function getConnector(kind: string): ExportConnector<any> {
  const c = connectors.get(kind);
  if (!c) throw fail("unknown_connector", "validation_failed", `Unknown connector "${kind}"`);
  return c;
}

export const listConnectorKinds = () => [...connectors.keys()];
