import React, { useState, useMemo } from "react";
import { Card, CardHeader, CardTitle, CardContent } from "../../../components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../../components/ui/select";
import ContributionGraph from "../../../components/ContributionGraph";

const ActivityJourney = ({ email, theme }) => {
  const [selectedYear, setSelectedYear] = useState("rolling");

  const yearOptions = useMemo(() => {
    const currentYear = new Date().getFullYear();
    return [
      { value: "rolling", label: "Last 365 Days" },
      { value: String(currentYear), label: String(currentYear) },
      { value: String(currentYear - 1), label: String(currentYear - 1) },
    ];
  }, []);

  return (
    <Card className="border-border shadow-sm">
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <CardTitle className="text-lg font-bold flex items-center gap-2">
          Your Journey
        </CardTitle>
        <div className="flex flex-col items-end gap-2">
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-muted text-[10px] font-bold text-muted-foreground">
            <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
            LIVE TRACKING
          </div>
          <Select value={selectedYear} onValueChange={setSelectedYear}>
            <SelectTrigger size="sm" aria-label="Filter activity by year" className="h-7 w-[140px] text-xs">
              <SelectValue placeholder="Last 365 Days" />
            </SelectTrigger>
            <SelectContent align="end">
              {yearOptions.map((option) => (
                <SelectItem key={option.value} value={option.value} className="text-xs">
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      <CardContent>
        <ContributionGraph
          email={email}
          token={localStorage.getItem("token")}
          isDark={theme === "dark"}
          selectedYear={selectedYear}
        />
      </CardContent>
    </Card>
  );
};

export default ActivityJourney;
