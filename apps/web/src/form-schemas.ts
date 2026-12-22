import { z } from "zod";

export const registerFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name is required")
    .max(100, "Name must be 100 characters or fewer"),
  email: z
    .string()
    .trim()
    .min(1, "Email is required")
    .email("Please enter a valid email address")
    .max(254, "Email must be 254 characters or fewer"),
  password: z
    .string()
    .min(12, "Password must be at least 12 characters")
    .max(128, "Password must be 128 characters or fewer"),
});

export const signInFormSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, "Email is required")
    .email("Please enter a valid email address")
    .max(254, "Email must be 254 characters or fewer"),
  password: z.string().min(1, "Password is required"),
});

export const createWorkspaceFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Business name is required")
    .max(100, "Business name must be 100 characters or fewer"),
});

export const forgotPasswordFormSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, "Email is required")
    .email("Please enter a valid email address")
    .max(254, "Email must be 254 characters or fewer"),
});

export const resetPasswordFormSchema = z.object({
  password: z
    .string()
    .min(12, "Password must be at least 12 characters")
    .max(128, "Password must be 128 characters or fewer"),
});

export const acceptInvitationFormSchema = z.object({
  token: z
    .string()
    .trim()
    .min(1, "Invitation token is required")
    .length(43, "Invitation token must be exactly 43 characters")
    .regex(/^[A-Za-z0-9_-]{43}$/, "Invalid invitation token format"),
  name: z
    .string()
    .trim()
    .min(1, "Name is required")
    .max(100, "Name must be 100 characters or fewer"),
  password: z
    .string()
    .min(12, "Password must be at least 12 characters")
    .max(128, "Password must be 128 characters or fewer"),
});

export const inviteEmailFormSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, "Email is required")
    .email("Please enter a valid email address")
    .max(254, "Email must be 254 characters or fewer"),
});

type SafeParseResult =
  | { success: true; data: unknown }
  | {
      success: false;
      error: {
        issues: readonly { path: readonly (string | number | symbol)[]; message: string }[];
      };
    };

export function extractFieldErrors<T extends Record<string, string | undefined>>(
  result: SafeParseResult,
): T {
  const errors: Record<string, string> = {};
  if (!result.success) {
    for (const issue of result.error.issues) {
      const field = issue.path[0];
      if (typeof field === "string" && !errors[field]) {
        errors[field] = issue.message;
      }
    }
  }
  return errors as T;
}
