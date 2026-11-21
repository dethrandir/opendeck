function on_passive(ctx, self)
  local rowUnits = ctx:units({
    side = self.owner,
    row = self.row,
    tag = "historical",
    exclude_self = true
  })
  for _, unit in ipairs(rowUnits) do
    ctx:aura_power(unit, 1)
  end
end
