function on_passive(ctx, self)
  local allies = ctx:units({
    side = self.owner,
    row = self.row,
    tag = "soldier",
    exclude_self = true
  })
  for _, unit in ipairs(allies) do
    ctx:aura_power(unit, 1)
  end
end
