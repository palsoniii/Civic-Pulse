# One free server at Oracle Cloud. Everything here is within "Always Free" (checked 2026-12-27): 2 Arm CPUs, 12 GB of
# memory, 200 GB of disk, 5 disk backups, 20 GB of object storage. See docs/RUNBOOK.md for how to start.
terraform {
  required_version = "~> 1.17"
  required_providers {
    oci = { source = "oracle/oci", version = "10.1.0" }
  }
  # The state stays in this folder and out of Git. It holds no secrets, only what exists
}

# Who we are: ~/.oci/config, which the Oracle console writes for you
provider "oci" {
  region = var.region
}

data "oci_identity_availability_domains" "all" {
  compartment_id = var.tenancy_id
}

resource "oci_identity_compartment" "main" {
  compartment_id = var.tenancy_id
  name           = "civicpulse"
  description    = "CivicPulse"
}

# ── Network: only 80 and 443 are open to the internet ────────────────────────────────────────────────────────────────
resource "oci_core_vcn" "main" {
  compartment_id = oci_identity_compartment.main.id
  display_name   = "civicpulse"
  cidr_blocks    = ["10.0.0.0/24"]
}

resource "oci_core_internet_gateway" "main" {
  compartment_id = oci_identity_compartment.main.id
  vcn_id         = oci_core_vcn.main.id
}

resource "oci_core_route_table" "main" {
  compartment_id = oci_identity_compartment.main.id
  vcn_id         = oci_core_vcn.main.id
  route_rules {
    destination       = "0.0.0.0/0"
    network_entity_id = oci_core_internet_gateway.main.id
  }
}

resource "oci_core_security_list" "main" {
  compartment_id = oci_identity_compartment.main.id
  vcn_id         = oci_core_vcn.main.id
  display_name   = "civicpulse"

  egress_security_rules {
    destination = "0.0.0.0/0"
    protocol    = "all"
  }
  dynamic "ingress_security_rules" {
    for_each = [80, 443]
    content {
      source   = "0.0.0.0/0"
      protocol = "6" # TCP
      tcp_options {
        min = ingress_security_rules.value
        max = ingress_security_rules.value
      }
    }
  }
  # SSH only from inside this network, which means through the bastion below
  ingress_security_rules {
    source   = "10.0.0.0/24"
    protocol = "6"
    tcp_options {
      min = 22
      max = 22
    }
  }
  # "This packet is too big". Without it some connections hang
  ingress_security_rules {
    source   = "0.0.0.0/0"
    protocol = "1" # ICMP
    icmp_options {
      type = 3
      code = 4
    }
  }
}

resource "oci_core_subnet" "main" {
  compartment_id    = oci_identity_compartment.main.id
  vcn_id            = oci_core_vcn.main.id
  cidr_block        = "10.0.0.0/24"
  route_table_id    = oci_core_route_table.main.id
  security_list_ids = [oci_core_security_list.main.id]
}

# The way in for you: Oracle checks who you are, and opens a tunnel to SSH for up to three hours
resource "oci_bastion_bastion" "main" {
  compartment_id               = oci_identity_compartment.main.id
  bastion_type                 = "STANDARD"
  name                         = "civicpulse"
  target_subnet_id             = oci_core_subnet.main.id
  client_cidr_block_allow_list = var.admin_addresses
  max_session_ttl_in_seconds   = 10800
}

# ── Server ───────────────────────────────────────────────────────────────────────────────────────────────────────────
data "oci_core_images" "ubuntu" {
  compartment_id           = var.tenancy_id
  operating_system         = "Canonical Ubuntu"
  operating_system_version = "24.04"
  shape                    = "VM.Standard.A1.Flex"
  sort_by                  = "TIMECREATED"
  sort_order               = "DESC"
}

resource "oci_core_instance" "main" {
  compartment_id      = oci_identity_compartment.main.id
  availability_domain = data.oci_identity_availability_domains.all.availability_domains[var.availability_domain - 1].name
  display_name        = "civicpulse"
  shape               = "VM.Standard.A1.Flex"
  shape_config {
    ocpus         = 2
    memory_in_gbs = 12
  }
  source_details {
    source_type             = "image"
    source_id               = data.oci_core_images.ubuntu.images[0].id
    boot_volume_size_in_gbs = 100
  }
  create_vnic_details {
    subnet_id        = oci_core_subnet.main.id
    assign_public_ip = false # it gets the reserved one below, which stays when the server is replaced
  }
  metadata = {
    ssh_authorized_keys = file(pathexpand(var.ssh_public_key))
    user_data           = base64encode(file("${path.module}/cloud-init.yaml"))
  }
  instance_options {
    are_legacy_imds_endpoints_disabled = true
  }
  lifecycle {
    # A newer Ubuntu image must not replace the running server and its data
    ignore_changes = [source_details[0].source_id, metadata]
  }
}

data "oci_core_vnic_attachments" "main" {
  compartment_id = oci_identity_compartment.main.id
  instance_id    = oci_core_instance.main.id
}

data "oci_core_private_ips" "main" {
  vnic_id = data.oci_core_vnic_attachments.main.vnic_attachments[0].vnic_id
}

resource "oci_core_public_ip" "main" {
  compartment_id = oci_identity_compartment.main.id
  lifetime       = "RESERVED"
  display_name   = "civicpulse"
  private_ip_id  = data.oci_core_private_ips.main.private_ips[0].id
}

# ── Backups ──────────────────────────────────────────────────────────────────────────────────────────────────────────
# The whole disk once a week, kept for three weeks: never more than the five free ones
resource "oci_core_volume_backup_policy" "weekly" {
  compartment_id = oci_identity_compartment.main.id
  display_name   = "civicpulse-weekly"
  schedules {
    backup_type       = "INCREMENTAL"
    period            = "ONE_WEEK"
    day_of_week       = "SUNDAY"
    hour_of_day       = 4
    retention_seconds = 21 * 24 * 60 * 60
    time_zone         = "UTC"
  }
}

resource "oci_core_volume_backup_policy_assignment" "server" {
  asset_id  = oci_core_instance.main.boot_volume_id
  policy_id = oci_core_volume_backup_policy.weekly.id
}

# The databases and photos every night, see templates/backup.yaml of the chart
data "oci_objectstorage_namespace" "main" {
  compartment_id = var.tenancy_id
}

resource "oci_objectstorage_bucket" "backup" {
  compartment_id = oci_identity_compartment.main.id
  namespace      = data.oci_objectstorage_namespace.main.namespace
  name           = "civicpulse-backup"
  access_type    = "NoPublicAccess"
  lifecycle {
    prevent_destroy = true
  }
}

# ── Money ────────────────────────────────────────────────────────────────────────────────────────────────────────────
# An email as soon as anything costs a cent
resource "oci_budget_budget" "main" {
  compartment_id = var.tenancy_id
  amount         = 1
  reset_period   = "MONTHLY"
  target_type    = "COMPARTMENT"
  targets        = [var.tenancy_id]
  display_name   = "nothing-may-cost-money"
}

resource "oci_budget_alert_rule" "main" {
  budget_id      = oci_budget_budget.main.id
  type           = "ACTUAL"
  threshold      = 1
  threshold_type = "PERCENTAGE"
  recipients     = var.budget_email
  message        = "Something in the Oracle account of CivicPulse costs money."
}
