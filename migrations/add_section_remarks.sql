-- SQL Migration: Section-level remarks for Earnings and Deductions
-- Run this in your Supabase SQL Editor before deploying the matching frontend.

ALTER TABLE payroll_remarks
  ADD COLUMN IF NOT EXISTS earnings_remarks   TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS deductions_remarks TEXT DEFAULT '';
