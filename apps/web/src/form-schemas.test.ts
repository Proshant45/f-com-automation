import { expect, test } from "bun:test";
import {
  acceptInvitationFormSchema,
  createWorkspaceFormSchema,
  extractFieldErrors,
  forgotPasswordFormSchema,
  inviteEmailFormSchema,
  registerFormSchema,
  resetPasswordFormSchema,
  signInFormSchema,
} from "./form-schemas.ts";

test("registerFormSchema validates name, email, and 12-128 char password", () => {
  const valid = {
    name: "Valid User",
    email: "user@example.com",
    password: "securepassword123",
  };
  expect(registerFormSchema.safeParse(valid).success).toBe(true);

  // Missing / empty name
  const emptyName = registerFormSchema.safeParse({ ...valid, name: "   " });
  expect(emptyName.success).toBe(false);
  if (!emptyName.success) {
    const errors = extractFieldErrors<{ name?: string }>(emptyName);
    expect(errors.name).toBe("Name is required");
  }

  // Invalid email
  const badEmail = registerFormSchema.safeParse({ ...valid, email: "not-an-email" });
  expect(badEmail.success).toBe(false);
  if (!badEmail.success) {
    const errors = extractFieldErrors<{ email?: string }>(badEmail);
    expect(errors.email).toBe("Please enter a valid email address");
  }

  // Short password (< 12 chars)
  const shortPass = registerFormSchema.safeParse({ ...valid, password: "short" });
  expect(shortPass.success).toBe(false);
  if (!shortPass.success) {
    const errors = extractFieldErrors<{ password?: string }>(shortPass);
    expect(errors.password).toBe("Password must be at least 12 characters");
  }
});

test("signInFormSchema validates email format and presence of password", () => {
  expect(
    signInFormSchema.safeParse({ email: "user@example.com", password: "anypassword" }).success,
  ).toBe(true);

  const invalid = signInFormSchema.safeParse({ email: "bad-email", password: "" });
  expect(invalid.success).toBe(false);
  if (!invalid.success) {
    const errors = extractFieldErrors<{ email?: string; password?: string }>(invalid);
    expect(errors.email).toBe("Please enter a valid email address");
    expect(errors.password).toBe("Password is required");
  }
});

test("createWorkspaceFormSchema validates trimmed business name", () => {
  expect(createWorkspaceFormSchema.safeParse({ name: "Dhaka Fashion Store" }).success).toBe(true);

  const empty = createWorkspaceFormSchema.safeParse({ name: "   " });
  expect(empty.success).toBe(false);
  if (!empty.success) {
    const errors = extractFieldErrors<{ name?: string }>(empty);
    expect(errors.name).toBe("Business name is required");
  }

  const tooLong = createWorkspaceFormSchema.safeParse({ name: "a".repeat(101) });
  expect(tooLong.success).toBe(false);
});

test("forgotPasswordFormSchema and resetPasswordFormSchema enforce valid credentials", () => {
  expect(forgotPasswordFormSchema.safeParse({ email: "valid@example.com" }).success).toBe(true);
  expect(forgotPasswordFormSchema.safeParse({ email: "invalid" }).success).toBe(false);

  expect(resetPasswordFormSchema.safeParse({ password: "newpassword1234" }).success).toBe(true);
  expect(resetPasswordFormSchema.safeParse({ password: "tooshort" }).success).toBe(false);
});

test("acceptInvitationFormSchema enforces 43-character token and password requirements", () => {
  const validToken = "A".repeat(43);
  expect(
    acceptInvitationFormSchema.safeParse({
      token: validToken,
      name: "Staff Member",
      password: "strongpassword12",
    }).success,
  ).toBe(true);

  const wrongLength = acceptInvitationFormSchema.safeParse({
    token: "short-token",
    name: "Staff",
    password: "strongpassword12",
  });
  expect(wrongLength.success).toBe(false);
  if (!wrongLength.success) {
    const errors = extractFieldErrors<{ token?: string }>(wrongLength);
    expect(errors.token).toBe("Invitation token must be exactly 43 characters");
  }
});

test("inviteEmailFormSchema validates email for staff invitations", () => {
  expect(inviteEmailFormSchema.safeParse({ email: "colleague@store.com" }).success).toBe(true);
  expect(inviteEmailFormSchema.safeParse({ email: "bademail" }).success).toBe(false);
});
