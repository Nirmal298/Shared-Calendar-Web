/** Request validation shared by the REST API and the MCP tool layer. */
import { z } from "zod";
import { isValidTimeZone } from "./time";

const timeZone = z
  .string()
  .refine(isValidTimeZone, { message: "Unknown IANA time zone." });

const isoDateTime = z
  .string()
  .min(10)
  .describe('ISO 8601 date-time, e.g. "2026-06-10T15:00:00" or "2026-06-10T15:00:00+05:30"');

export const createEventSchema = z.object({
  title: z.string().min(1, "A title is required").max(300),
  startIso: isoDateTime,
  endIso: isoDateTime,
  timeZone,
  description: z.string().max(4000).optional(),
  force: z.boolean().optional().default(false),
});

export const updateEventSchema = z
  .object({
    title: z.string().min(1).max(300).optional(),
    startIso: isoDateTime.optional(),
    endIso: isoDateTime.optional(),
    timeZone: timeZone.optional(),
    description: z.string().max(4000).optional(),
    force: z.boolean().optional().default(false),
  })
  .refine(
    (v) =>
      v.title !== undefined ||
      v.startIso !== undefined ||
      v.endIso !== undefined ||
      v.description !== undefined ||
      v.timeZone !== undefined,
    { message: "Provide at least one field to change." },
  )
  .refine((v) => (v.startIso === undefined) === (v.endIso === undefined) || true, {
    message: "Start and end should normally be changed together.",
  });

export const availabilitySchema = z.object({
  startIso: isoDateTime,
  endIso: isoDateTime,
  timeZone,
  ignoreEventId: z.string().optional(),
  suggestionLimit: z.number().int().min(1).max(10).optional().default(3),
});

export const listQuerySchema = z.object({
  timeMin: isoDateTime.optional(),
  timeMax: isoDateTime.optional(),
  timeZone: timeZone.optional(),
});

export type CreateEventInput = z.infer<typeof createEventSchema>;
export type UpdateEventInput = z.infer<typeof updateEventSchema>;
export type AvailabilityInput = z.infer<typeof availabilitySchema>;
