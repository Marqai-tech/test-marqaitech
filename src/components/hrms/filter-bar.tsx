"use client";

import { Search, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { WHEN_FILTERS, type InterviewType, type WhenFilter } from "@/lib/interviews";

const TYPE_OPTIONS: { value: InterviewType | "all"; label: string }[] = [
  { value: "all", label: "All Interview Types" },
  { value: "technical", label: "Technical" },
  { value: "hr", label: "HR" },
  { value: "managerial", label: "Managerial" },
  { value: "final", label: "Final" },
  { value: "portfolio", label: "Portfolio Review" },
];

interface FilterBarProps {
  search: string;
  onSearchChange: (value: string) => void;
  typeFilter: InterviewType | "all";
  onTypeChange: (value: InterviewType | "all") => void;
  whenFilter: WhenFilter;
  onWhenChange: (value: WhenFilter) => void;
  resultCount: number;
  totalCount: number;
  onReset: () => void;
  isFiltered: boolean;
}

/**
 * One tidy filter row: search + type + when. Every control keeps its
 * full label on one line — no squeezed or broken wording.
 */
export function FilterBar({
  search,
  onSearchChange,
  typeFilter,
  onTypeChange,
  whenFilter,
  onWhenChange,
  resultCount,
  totalCount,
  onReset,
  isFiltered,
}: FilterBarProps) {
  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        {/* Search */}
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search candidate or position"
            aria-label="Search interviews"
            className="h-10 pl-9 pr-8 whitespace-nowrap"
          />
          {search && (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-4" aria-hidden />
            </button>
          )}
        </div>

        {/* Interview type */}
        <Select value={typeFilter} onValueChange={(v) => onTypeChange(v as InterviewType | "all")}>
          <SelectTrigger className="h-10 w-full sm:w-52" aria-label="Filter by interview type">
            <SelectValue placeholder="All Interview Types" />
          </SelectTrigger>
          <SelectContent>
            {TYPE_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value} className="whitespace-nowrap">
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {/* When */}
        <Select value={whenFilter} onValueChange={(v) => onWhenChange(v as WhenFilter)}>
          <SelectTrigger className="h-10 w-full sm:w-44" aria-label="Filter by date">
            <SelectValue placeholder="All Dates" />
          </SelectTrigger>
          <SelectContent>
            {WHEN_FILTERS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value} className="whitespace-nowrap">
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Result summary + reset */}
      <div className="flex items-center justify-between gap-3 lg:justify-end">
        <p className="whitespace-nowrap text-sm text-muted-foreground" aria-live="polite">
          Showing <span className="font-semibold text-foreground">{resultCount}</span> of{" "}
          <span className="font-semibold text-foreground">{totalCount}</span> candidates
        </p>
        {isFiltered && (
          <Button variant="ghost" size="sm" onClick={onReset} className="whitespace-nowrap">
            <X className="size-4" aria-hidden />
            Reset Filters
          </Button>
        )}
      </div>
    </div>
  );
}
