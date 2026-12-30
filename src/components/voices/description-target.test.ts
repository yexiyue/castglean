import { expect, it } from "vitest";
import { descriptionTarget, sameTarget } from "./description-target";

it("requires fresh online consent when a connection is edited or unavailable", () => {
  const defaultModel = { connectionId: "server", modelId: "model" };
  const connections = [{ id: "server", revision: 1 }];
  const consent = descriptionTarget({ defaultModel, connections });
  expect(consent).not.toBeNull();
  expect(
    sameTarget(consent, descriptionTarget({ defaultModel, connections })),
  ).toBe(true);
  expect(
    sameTarget(
      consent,
      descriptionTarget({
        defaultModel: { ...defaultModel, modelId: "other" },
        connections,
      }),
    ),
  ).toBe(false);
  connections[0].revision++;
  expect(
    sameTarget(consent, descriptionTarget({ defaultModel, connections })),
  ).toBe(false);
  expect(descriptionTarget({ defaultModel, connections: [] })).toBeNull();
  expect(descriptionTarget(null)).toBeNull();
});
