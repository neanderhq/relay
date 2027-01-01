"use client"

import * as React from "react"
import { ChevronLeft, ChevronRight } from "../../app/house/glyphs"
import { DayPicker } from "react-day-picker"
import { cn } from "../../lib/utils"

const arrow = "grid size-(--cell-size) cursor-pointer border-0 bg-transparent p-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"

/** One month of days. The cells are 44px on a phone. */
function Calendar({ className, classNames, ...props }: React.ComponentProps<typeof DayPicker>) {
  return (
    <DayPicker data-slot="calendar" showOutsideDays className={cn("w-fit p-3 [--cell-size:32px] max-md:[--cell-size:40px]", className)}
      // The spoken name contains the day number that is on screen.
      labels={{ labelDayButton: date => date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) }}
      classNames={{
        months: "relative", month: "grid gap-3",
        nav: "absolute inset-x-0 top-0 flex items-center justify-between",
        button_previous: arrow, button_next: arrow,
        month_caption: "flex h-(--cell-size) items-center justify-center", caption_label: "text-sm font-medium",
        month_grid: "w-auto! min-w-0! border-collapse", weekdays: "flex border-0! bg-transparent!", week: "mt-1 flex border-0! bg-transparent!",
        weekday: "w-(--cell-size) border-0! bg-transparent! p-0! text-center text-xs font-normal text-muted-foreground",
        day: "size-(--cell-size) border-0! bg-transparent! p-0! text-center",
        day_button: "grid size-(--cell-size) cursor-pointer border-0 bg-transparent p-0 place-items-center rounded-lg text-sm transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-40",
        today: "[&>button]:font-semibold [&>button]:text-primary", outside: "text-muted-foreground",
        selected: "[&>button]:bg-primary! [&>button]:font-medium [&>button]:text-primary-foreground!", hidden: "invisible",
        ...classNames,
      }}
      components={{ Chevron: ({ orientation }) => orientation === "left" ? <ChevronLeft aria-hidden="true" className="size-4" /> : <ChevronRight aria-hidden="true" className="size-4" /> }}
      {...props} />
  )
}

export { Calendar }
